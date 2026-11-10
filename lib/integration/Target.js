import chalk from 'chalk'
import bower from 'bower'
import semver from 'semver'
import fs from 'fs-extra'
import path from 'path'
import os from 'os'
import { ADAPT_ALLOW_PRERELEASE } from '../util/constants.js'
import gitClone from '../util/gitClone.js'
import clonePlugin from './PluginManagement/clone.js'
import Plugin from './Plugin.js'
/** @typedef {import("./Project.js").default} Project */
const semverOptions = { includePrerelease: ADAPT_ALLOW_PRERELEASE }

export default class Target extends Plugin {
  /**
   * @param {Object} options
   * @param {string} options.name
   * @param {string} options.requestedVersion
   * @param {boolean} options.isContrib
   * @param {boolean} options.isCompatibleEnabled whether to target the latest compatible version for all plugin installations (overrides requestedVersion)
   * @param {Project} options.project
   * @param {string} options.cwd
   * @param {Object} options.logger
   */
  constructor ({
    name,
    requestedVersion = '*',
    isContrib = false,
    isCompatibleEnabled = false,
    project,
    cwd = (project?.cwd ?? process.cwd()),
    logger
  } = {}) {
    super({
      name,
      requestedVersion,
      isContrib,
      isCompatibleEnabled,
      project,
      cwd,
      logger
    })
    // The version to be installed
    this.versionToApply = null
    // Keep the project version preupdate
    this.preUpdateProjectVersion = null
    // Was explicitly skipped by the user
    this._isSkipped = null
    // Already installed at versionToApply, so the install is left out
    this._isAlreadyInstalled = null
    // Marks that this target was uninstalled, true, false and null
    this._wasUninstalled = null
  }

  /**
   * Was explicitly skipped by the user
   * @returns {boolean}
   */
  get isSkipped () {
    return Boolean(this._isSkipped)
  }

  /**
   * Already installed at the version that would be applied
   * @returns {boolean}
   */
  get isAlreadyInstalled () {
    return Boolean(this._isAlreadyInstalled)
  }

  get isNoApply () {
    return (this.isPresent && this.versionToApply === null)
  }

  /** @returns {boolean} */
  get hasProposedVersion () {
    return (this.matchedVersion !== null)
  }

  /** @returns {boolean} */
  get isToBeInstalled () {
    return (this.versionToApply !== null && !this._isSkipped && !this._isAlreadyInstalled)
  }

  /** @returns {boolean} */
  get isInstallSuccessful () {
    return (this.isToBeInstalled && this.isUpToDate)
  }

  /** @returns {boolean} */
  get isInstallFailure () {
    return (this.isToBeInstalled && !this.isUpToDate)
  }

  /** @returns {boolean} */
  get isToBeUninstalled () {
    return (this.versionToApply !== null && !this._isSkipped)
  }

  /** @returns {boolean} */
  get isUninstallSuccessful () {
    return (this.isToBeUninstalled && this._wasUninstalled)
  }

  /** @returns {boolean} */
  get isUninstallFailure () {
    return (this.isToBeUninstalled && !this._wasUninstalled)
  }

  /** @returns {boolean} */
  get isToBeUpdated () {
    return (this.versionToApply !== null && !this._isSkipped)
  }

  /** @returns {boolean} */
  get isUpdateSuccessful () {
    return (this.isToBeUpdated && this.isUpToDate)
  }

  /** @returns {boolean} */
  get isUpdateFailure () {
    return (this.isToBeUpdated && !this.isUpToDate)
  }

  /** @returns {boolean} */
  get isApplyLatestCompatibleVersion () {
    return (this.hasFrameworkCompatibleVersion &&
      semver.satisfies(this.latestCompatibleSourceVersion, this.matchedVersion, semverOptions))
  }

  markSkipped () {
    this._isSkipped = true
  }

  markInstallable () {
    if (this.isGitSource && this.matchedVersion) {
      this.versionToApply = this.matchedVersion
      return
    }
    if (!this.isApplyLatestCompatibleVersion && !(this.isLocalSource && this.latestSourceVersion)) return
    this.versionToApply = this.matchedVersion
  }

  /**
   * Leave the install out if the project already has versionToApply. Local
   * sources are always copied, as their version does not track edits. Reads
   * the installed version through a separate Plugin so this target's project
   * info stays unset, which install() relies on to pick its install route.
   */
  async markAlreadyInstalled () {
    if (!this.isToBeInstalled || this.isLocalSource) return
    const installed = new Plugin({ name: this.packageName, project: this.project, cwd: this.cwd })
    await installed.fetchProjectInfo()
    if (installed.projectVersion !== this.versionToApply) return
    this._isAlreadyInstalled = true
  }

  markUpdateable () {
    if (!this.isPresent || this.isSkipped || !this.canBeUpdated) return
    if (this.projectVersion === this.matchedVersion) return
    this.versionToApply = this.matchedVersion
  }

  markMasterForInstallation () {
    this.versionToApply = 'master'
  }

  markRequestedForInstallation () {
    this.matchedVersion = this.matchedVersion ?? semver.maxSatisfying(this.sourceVersions, this.requestedVersion, semverOptions)
    if (this.projectVersion === this.matchedVersion) return
    this.versionToApply = this.matchedVersion
  }

  markLatestCompatibleForInstallation () {
    if (this.projectVersion === this.latestCompatibleSourceVersion) return
    this.versionToApply = this.latestCompatibleSourceVersion
  }

  markLatestForInstallation () {
    if (this.projectVersion === this.latestSourceVersion) return
    this.versionToApply = this.latestSourceVersion
  }

  markUninstallable () {
    if (!this.isPresent) return
    this.versionToApply = this.projectVersion
  }

  /**
   * Install a plugin via bower into outputPath. Runs from an isolated working
   * directory so an ambient project bower.json cannot inject its own
   * dependencies into the install directory (fixes #235). The project .bowerrc
   * is copied across so registry, proxy and other bower settings are preserved.
   * @param {string} pluginNameVersion e.g. adapt-contrib-media@7.0.6
   * @param {string} outputPath absolute path to the plugin type folder
   */
  async bowerInstall (pluginNameVersion, outputPath) {
    const isolatedCwd = await fs.mkdtemp(path.join(os.tmpdir(), 'adapt-cli-'))
    const bowerrcPath = path.join(this.cwd, '.bowerrc')
    if (await fs.pathExists(bowerrcPath)) {
      await fs.copy(bowerrcPath, path.join(isolatedCwd, '.bowerrc'))
    }
    try {
      await new Promise((resolve, reject) => {
        bower.commands.install([pluginNameVersion], null, {
          directory: outputPath,
          cwd: isolatedCwd,
          registry: this.BOWER_REGISTRY_CONFIG
        })
          .on('end', resolve)
          .on('error', err => {
            err = new Error(`Bower reported ${err}`)
            this._error = err
            reject(err)
          })
      })
    } finally {
      await fs.rm(isolatedCwd, { recursive: true, force: true })
    }
  }

  async install ({ clone = false } = {}) {
    const logger = this.logger
    const pluginTypeFolder = await this.getTypeFolder()
    if (this.isLocalSource) {
      await fs.ensureDir(path.resolve(this.cwd, 'src', pluginTypeFolder))
      const pluginPath = path.resolve(this.cwd, 'src', pluginTypeFolder, this.packageName)
      await fs.rm(pluginPath, { recursive: true, force: true })
      await fs.copy(this.sourcePath, pluginPath, { recursive: true })
      const bowerJSON = await fs.readJSON(path.join(pluginPath, 'bower.json'))
      bowerJSON._source = this.sourcePath
      bowerJSON._wasInstalledFromPath = true
      await fs.writeJSON(path.join(pluginPath, '.bower.json'), bowerJSON, { spaces: 2, replacer: null })
      this._projectInfo = null
      await this.fetchProjectInfo()
      return
    }
    if (this.isGitSource) {
      const pluginPath = path.resolve(this.cwd, 'src', pluginTypeFolder, this.packageName)
      try {
        await clonePlugin({ url: this.gitUrl, destPath: pluginPath, branch: this.gitRef })
      } catch (error) {
        throw new Error(`The plugin was found but failed to clone from ${this.gitUrl}. Error ${error}`)
      }
      this._projectInfo = null
      await this.fetchProjectInfo()
      return
    }
    if (clone) {
      // clone install
      const repoDetails = await this.getRepositoryUrl()
      if (!repoDetails) throw new Error('Error: Plugin repository url could not be found.')
      await fs.ensureDir(path.resolve(this.cwd, 'src', pluginTypeFolder))
      const pluginPath = path.resolve(this.cwd, 'src', pluginTypeFolder, this.packageName)
      await fs.rm(pluginPath, { recursive: true, force: true })
      const url = repoDetails.url.replace(/^git:\/\//, 'https://')
      const branch = this.versionToApply !== '*' ? `v${this.versionToApply}` : null
      try {
        await gitClone({ url, dir: pluginPath, branch })
      } catch (error) {
        throw new Error(`The plugin was found but failed to download and install. Error ${error}`)
      }
      if (branch) logger?.log(chalk.green(this.packageName), `is on branch "${this.versionToApply}".`)
      this._projectInfo = null
      await this.fetchProjectInfo()
      return
    }
    // bower install
    const outputPath = path.join(this.cwd, 'src', pluginTypeFolder)
    const pluginPath = path.join(outputPath, this.packageName)
    try {
      await fs.rm(pluginPath, { recursive: true, force: true })
    } catch (err) {
      throw new Error(`There was a problem writing to the target directory ${pluginPath}`)
    }
    await this.bowerInstall(`${this.packageName}@${this.versionToApply}`, outputPath)
    const bowerJSON = await fs.readJSON(path.join(pluginPath, 'bower.json'))
    bowerJSON.version = bowerJSON.version ?? this.versionToApply;
    await fs.writeJSON(path.join(pluginPath, '.bower.json'), bowerJSON, { spaces: 2, replacer: null })
    this._projectInfo = null
    await this.fetchProjectInfo()
  }

  async update () {
    if (!this.isToBeUpdated) throw new Error()
    const typeFolder = await this.getTypeFolder()
    const outputPath = path.join(this.cwd, 'src', typeFolder)
    const pluginPath = path.join(outputPath, this.name)
    if (this.isGitSource) {
      this.preUpdateProjectVersion = this.projectVersion
      try {
        await clonePlugin({ url: this.gitUrl, destPath: pluginPath })
      } catch (error) {
        throw new Error(`The plugin was found but failed to clone from ${this.gitUrl}. Error ${error}`)
      }
      this._projectInfo = null
      await this.fetchProjectInfo()
      return
    }
    try {
      await fs.rm(pluginPath, { recursive: true, force: true })
    } catch (err) {
      throw new Error(`There was a problem writing to the target directory ${pluginPath}`)
    }
    await this.bowerInstall(`${this.packageName}@${this.matchedVersion}`, outputPath)
    this.preUpdateProjectVersion = this.projectVersion
    this._projectInfo = null
    await this.fetchProjectInfo()
  }

  async uninstall () {
    try {
      if (!this.isToBeUninstalled) throw new Error()
      await fs.rm(this.projectPath, { recursive: true, force: true })
      this._wasUninstalled = true
    } catch (err) {
      this._wasUninstalled = false
      throw new Error(`There was a problem writing to the target directory ${this.projectPath}`)
    }
  }

  isNameMatch (name) {
    const tester = new RegExp(`${name}$`, 'i')
    return tester.test(this.packageName)
  }

  /**
   * Read plugin data from pluginPath
   * @param {Object} options
   * @param {string} options.pluginPath Path to source directory
   * @param {string} [options.projectPath=process.cwd()] Optional path to potential installation project
   * @returns {Target}
   */
  static async fromPath ({
    pluginPath,
    projectPath = process.cwd()
  }) {
    const target = new Target({
      name: pluginPath,
      cwd: projectPath
    })
    await target.fetchLocalSourceInfo()
    return target
  }
}

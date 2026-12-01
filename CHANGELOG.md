# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## Unreleased

### Changed
- Updated `azure-pipelines-task-lib` to 5.283.3.

## 1.0.0

### Added
- `SetupLocally@1`: installs the Locally CLI and plugins, starts `locally ci` in the background and configures DNS for `*.locally`. It signs in with an OIDC token for an Azure Resource Manager service connection (Workload Identity Federation) or with a CI Key.
- `SetupLocally@1` has a `containerRuntime` input (`auto`, `docker` or `podman`), which sets `LOCALLY_CONTAINER_RUNTIME` for `locally ci`. It defaults to `auto`, which uses Docker on Microsoft-hosted Linux agents - their rootless Podman, which Locally would otherwise prefer, runs some images incorrectly - and leaves Locally's own detection in place everywhere else. This needs Locally 2026.10.01 or later; older versions ignore the variable.
- `InstallLocallyPlugins@1`: installs Locally plugins later in a job than `SetupLocally@1`, reusing its sign-in.
- `TeardownLocally@1`: stops `locally ci`, removes the DNS configuration for `*.locally`, and uploads `locally ci`'s log if the job failed.
- `SaveLocallySnapshot@1`: takes a snapshot of everything in Locally with `locally snapshot save`, optionally encrypted with a passphrase, and optionally uploads it as a pipeline artifact and/or shares it with your Locally Team. Its output variables are `snapshotName`, `snapshotPath` and `artifactName`.
- `LoadLocallySnapshot@1`: replaces everything in Locally with a snapshot, using `locally snapshot load`. The snapshot can be one on the agent (by name, by path, or the one in a folder a pipeline artifact was downloaded to) or one shared with your Locally Team.

'use strict';
// The version of each built product of a release: VERSION.json's `android_version` (the Android app) and `mesh_version` (the private network helper) name the
// release that last built it ("The release store" in docs/design/update-check-and-versions.md). A field that is absent or not X.Y.Z means `app_version`, so a
// tree without the fields behaves as one version for everything. apps/android/app/build.gradle.kts repeats the rule in Gradle.
const VERSION = /^\d+\.\d+\.\d+$/;

const productVersion = (info, field) => (VERSION.test(String(info?.[field] ?? '')) ? info[field] : info?.app_version);
const androidVersion = info => productVersion(info, 'android_version');
const meshVersion = info => productVersion(info, 'mesh_version');

module.exports = { androidVersion, meshVersion };

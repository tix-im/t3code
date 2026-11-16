{ pkgs }:
let
  android = pkgs.androidenv.composeAndroidPackages {
    platformVersions = [ "37" ];
    buildToolsVersions = [
      "36.0.0"
      "37.0.0"
    ];
    includeNDK = true;
    ndkVersions = [ "27.1.12297006" ];
    cmakeVersions = [ "3.22.1" ];
    includeEmulator = false;
  };
in
pkgs.mkShell {
  packages = [
    pkgs.nodejs_26
    pkgs.pnpm_12
    pkgs.jdk17
    pkgs.ktlint
    pkgs.detekt
    pkgs.git
    android.androidsdk
  ];
  ANDROID_HOME = "${android.androidsdk}/libexec/android-sdk";
  ANDROID_SDK_ROOT = "${android.androidsdk}/libexec/android-sdk";
  JAVA_HOME = pkgs.jdk17.home;
  GRADLE_OPTS = "-Dorg.gradle.project.android.aapt2FromMavenOverride=${android.androidsdk}/libexec/android-sdk/build-tools/37.0.0/aapt2";
  npm_config_pm_on_fail = "ignore";
  npm_config_manage_package_manager_versions = "false";
  shellHook = ''
    export PATH="$PWD/node_modules/.bin:$PATH"
  '';
}

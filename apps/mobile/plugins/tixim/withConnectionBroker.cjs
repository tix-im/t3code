const {
  AndroidConfig,
  withAndroidManifest,
  withProjectBuildGradle,
} = require("expo/config-plugins");

module.exports = function withConnectionBroker(config) {
  config = withProjectBuildGradle(config, (next) => {
    const marker = "// Tix application broker SDK repository";
    if (!next.modResults.contents.includes(marker)) {
      next.modResults.contents += `\n${marker}
allprojects {
    repositories {
        def brokerRepository = System.getenv("TIX_BROKER_MAVEN_REPOSITORY")
        if (brokerRepository) { maven { url = uri(brokerRepository) } }
    }
}
`;
    }
    return next;
  });
  return withAndroidManifest(config, (next) => {
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(next.modResults);
    const action = "org.tixim.broker.OPEN_APPLICATION";
    activity["intent-filter"] ??= [];
    if (
      !activity["intent-filter"].some((filter) =>
        filter.action?.some((entry) => entry.$["android:name"] === action),
      )
    ) {
      activity["intent-filter"].push({
        action: [{ $: { "android:name": action } }],
        category: [{ $: { "android:name": "android.intent.category.DEFAULT" } }],
      });
    }
    activity["meta-data"] ??= [];
    for (const [name, value] of Object.entries({
      application: "t3-code",
      minVersion: "1",
      maxVersion: "1",
    })) {
      const key = `org.tixim.broker.${name}`;
      activity["meta-data"] = activity["meta-data"].filter(
        (entry) => entry.$["android:name"] !== key,
      );
      activity["meta-data"].push({ $: { "android:name": key, "android:value": value } });
    }
    return next;
  });
};

import { expect, it } from "vite-plus/test";

import { endpointRows } from "./endpointSetup.logic";

it("lists unsaved endpoints before saved ones, per context", () => {
  const endpoint = (target: string) => ({
    target,
    service: "default/t3",
    instance: "main",
    name: target.split("/").at(-1) ?? "",
    bound: true,
    activeStreams: "",
  });
  const rows = endpointRows([endpoint("default/t3/main/a"), endpoint("default/t3/main/b")], "lab", [
    { context: "lab", target: "default/t3/main/a" },
    { context: "", target: "default/t3/main/b" },
  ]);
  expect(rows.map((row) => [row.endpoint.target, row.saved])).toEqual([
    ["default/t3/main/b", false],
    ["default/t3/main/a", true],
  ]);
});

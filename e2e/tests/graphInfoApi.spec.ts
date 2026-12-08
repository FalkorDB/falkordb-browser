import { expect } from "@playwright/test";
import { test } from "../infra/coverage";
import ApiCalls from "../logic/api/apiCalls";
import { getRandomString } from "../infra/utils";
import urls from "../config/urls.json";

test("@admin graph information uses the info field for each category", async ({ request }) => {
  const api = new ApiCalls();
  const graphName = getRandomString("graphInfoApi");
  await api.addGraph(graphName);
  try {
    await api.runQuery(graphName, "CREATE (:InfoLabel {infoProperty: 1})-[:INFO_REL]->(:OtherLabel)");
    const cases = [
      { type: "(function)", expected: "db.labels" },
      { type: "(property key)", expected: "infoProperty" },
      { type: "(label)", expected: "InfoLabel" },
      { type: "(relationship type)", expected: "INFO_REL" },
    ];
    for (const { type, expected } of cases) {
      const response = await request.get(`${urls.api.graphUrl}${encodeURIComponent(graphName)}/info`, {
        params: { type },
      });
      expect(response.status(), type).toBe(200);
      const body: { result: { data: { info?: string }[] } } = await response.json();
      expect.soft(body.result.data.map(row => row.info), type).toContain(expected);
    }
  } finally {
    const result = await api.removeGraph(graphName, "admin");
    // Soft, so a failed removal is listed without replacing the body's error.
    expect.soft(result.status, `remove graph ${graphName}`).toBeLessThan(400);
  }
});

test("@admin graph information rejects a missing or unsupported type", async ({ request }) => {
  const url = `${urls.api.graphUrl}${encodeURIComponent(getRandomString("graphInfoApi"))}/info`;
  for (const [params, message] of [[{}, "Type is required"], [{ type: "(index)" }, "Invalid Type"]] as const) {
    const response = await request.get(url, { params });
    expect(response.status(), message).toBe(400);
    expect(await response.json()).toEqual({ message });
  }
});

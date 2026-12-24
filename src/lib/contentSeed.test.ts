import { test } from "node:test";
import assert from "node:assert/strict";
import { contentSeed } from "../db/content-seed.generated.js";

test("food-label and protein article seed copy matches the reviewed editorial changes", () => {
  const foodLabels = contentSeed.find((item) => item.slug === "article-fl-3");
  const protein = contentSeed.find((item) => item.slug === "article-mn-1");

  assert.ok(foodLabels?.body.includes('"light," have defined criteria under U.S. labeling rules'));
  assert.ok(foodLabels?.body.includes("Read the Nutrition Facts panel and ingredient list"));
  assert.ok(!foodLabels?.body.includes("not strongly regulated"));
  assert.ok(protein?.body.includes("Why protein matters and why individual needs differ."));
  assert.ok(!protein?.body.includes("how much is usually enough"));
});

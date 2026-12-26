import { expect, it } from "vitest";
import { onlyExpectedReports, type EventLine } from "../src/events.ts";
import { publish } from "../src/publish.ts";
import { MemoryForge } from "./helpers/forge.ts";
import { entry, job } from "./helpers/plan.ts";

const report = (type: string): EventLine => ({
  type: "record_update_job_error",
  data: { "error-type": type, "error-details": null },
});

const run = (events: EventLine[]) =>
  publish(
    { repository: "octo/repo", prefix: "dependabot-anywhere", entries: [entry({ jobs: [job()] })] },
    () => Promise.resolve(events),
    new MemoryForge(),
  );

it.each([
  "pull_request_exists_for_security_update",
  "pull_request_exists_for_latest_version",
  "security_update_not_needed",
  "all_versions_ignored",
])("does not fail a run because of %s", async (type) => {
  expect(await run([report(type)])).toMatchObject({ errors: [], warnings: [] });
  expect(onlyExpectedReports([report(type)])).toBe(true);
});

it.each([
  "security_update_not_possible",
  "security_update_not_found",
  "security_update_dependency_not_found",
])("warns about %s, which another run would not change", async (type) => {
  const { errors, warnings } = await run([report(type)]);
  expect(errors).toEqual([]);
  expect(warnings).toHaveLength(1);
  expect(onlyExpectedReports([report(type)])).toBe(true);
});

it.each(["unknown_error", "registry_unreachable", "something_new"])("fails on %s", async (type) => {
  expect((await run([report(type)])).errors).toHaveLength(1);
  expect(onlyExpectedReports([report("security_update_not_needed"), report(type)])).toBe(false);
});

it("does not excuse a crash that reported nothing", () => {
  expect(onlyExpectedReports([])).toBe(false);
});

import { expect, test } from "bun:test";
import { file } from "bun";
import { readdir } from "node:fs/promises";

const workspaceGroups = [
  { directory: "apps", members: ["api", "web", "worker"] },
  { directory: "packages", members: ["db", "jobs", "shared", "storage"] },
] as const;

test("the root manifest registers both workspace groups", async () => {
  const manifest: unknown = await file(new URL("../package.json", import.meta.url)).json();
  expect(manifest).toMatchObject({
    private: true,
    workspaces: workspaceGroups.map(({ directory }) => `${directory}/*`),
  });
});

for (const { directory, members } of workspaceGroups) {
  test(`${directory} contains every required workspace`, async () => {
    const group = new URL(`../${directory}/`, import.meta.url);
    const directories = await readdir(group, { withFileTypes: true });
    const names = directories.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    expect(names).toEqual(expect.arrayContaining([...members]));
  });

  for (const name of members) {
    test(`@cloudvault/${name} is a private ESM workspace`, async () => {
      const manifestUrl = new URL(`../${directory}/${name}/package.json`, import.meta.url);
      const manifest: unknown = await file(manifestUrl).json();
      expect(manifest).toMatchObject({ name: `@cloudvault/${name}`, private: true, type: "module" });
    });
  }
}

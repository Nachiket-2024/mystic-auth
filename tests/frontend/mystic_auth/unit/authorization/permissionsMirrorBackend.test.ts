import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { PERMISSIONS } from "@/authorization/permissions";
import { ALL_PERMISSIONS } from "../../e2e/support/authenticatedMysticAuthApiRoutes";

const ENUM_FILE = "backend/mystic_auth/authorization/permissions.py";
// Vitest runs from frontend/ on the host and from /app in the container, which mounts the repo at /repo.
const enumPath = [resolve(process.cwd(), "..", ENUM_FILE), resolve("/repo", ENUM_FILE)].find(existsSync)!;
const backendEnum = readFileSync(enumPath, "utf8");
const backendActions = [...backendEnum.matchAll(/^ {4}[A-Z_]+ = "([^"]+)"$/gm)].map((match) => match[1]).sort();

describe("permission lists stay in step with the backend", () => {
    it("PERMISSIONS names every backend action", () => {
        expect(backendActions.length).toBeGreaterThan(0);
        expect(Object.values(PERMISSIONS).sort()).toEqual(backendActions);
    });

    it("the browser-test system profile holds every backend action", () => {
        expect([...ALL_PERMISSIONS].sort()).toEqual(backendActions);
    });
});

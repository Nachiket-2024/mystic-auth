// Every permission that shows or hides a control, checked in both directions:
// holding everything except that permission hides it, and holding only that
// permission plus what is needed to reach the page shows it.
//
// users:read_own, users:update_own, users:update_any and
// users:manage_privileged gate no control of their own; the backend enforces them.
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../../../../../frontend/e2e/playwright";
import {
  ALL_PERMISSIONS,
  API_BASE_URL,
  fulfillJson,
  installAuthenticatedMysticAuthApiRoutes,
  leastPrivilegeProfile,
  policies,
} from "../support/authenticatedMysticAuthApiRoutes";

const ACTIVE_EMAIL = "attacker+<script>@example.com";
const DELETED_EMAIL = "deleted@example.com";
// Inactive and not built in, so its row can offer Delete.
const RETIRED_POLICY = {
  ...policies[1], id: 3, name: "retired_reports", resource_type: "users",
  actions: ["users:read_own"], is_active: false,
};

async function signInWith(page: Page, permissions: string[]) {
  await installAuthenticatedMysticAuthApiRoutes(page, { ...leastPrivilegeProfile, permissions });
  await page.route(`${API_BASE_URL}/authorization/policies?**`, (route) =>
    route.request().method() === "GET"
      ? fulfillJson(route, [...policies, RETIRED_POLICY], { "x-total-count": "3" })
      : route.fallback(),
  );
}

const userRow = (page: Page, email: string) =>
  page.getByText(email, { exact: true }).locator("xpath=ancestor::tr");

async function openUsers(page: Page) {
  await page.goto("/users");
  await expect(userRow(page, ACTIVE_EMAIL)).toBeVisible();
}

/** Opens a row's "More actions" menu if it has one. No menu means no item either. */
async function openRowMenu(page: Page, email: string) {
  await openUsers(page);
  const trigger = userRow(page, email).getByRole("button", { name: "More actions" });
  if (await trigger.count()) {
    await trigger.click();
    await expect(page.getByRole("menu")).toBeVisible();
  }
}

async function openPolicies(page: Page) {
  await page.goto("/policies");
  await page.getByRole("button", { name: /expand all/i }).click();
  await expect(page.getByText(RETIRED_POLICY.name, { exact: true })).toBeVisible();
}

async function openDashboard(page: Page) {
  await page.goto("/dashboard");
  await expect(page.locator("main")).toBeVisible();
  // The password card renders for every account, so the page has loaded past the permission check.
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
}

const tile = (page: Page, label: string) =>
  page.locator("main").getByRole("button", { name: new RegExp(`^${label}`, "i") });
const navLink = (page: Page, name: string) =>
  page.getByRole("navigation").getByRole("link", { name, exact: true });
const bulkButton = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

interface Gate {
  control: string;
  permission: string;
  /** What else the caller needs to reach the page the control is on. */
  needs?: string[];
  /** Another permission that shows the same control, so hiding it means removing both. */
  or?: string;
  find: (page: Page) => Promise<Locator>;
}

const onUsers = (find: (page: Page) => Locator) => async (page: Page) => {
  await openUsers(page);
  return find(page);
};
const onRowMenu = (email: string, item: string) => async (page: Page) => {
  await openRowMenu(page, email);
  return page.getByRole("menuitem", { name: item, exact: true });
};
const onPolicies = (find: (page: Page) => Locator) => async (page: Page) => {
  await openPolicies(page);
  return find(page);
};
const onDashboard = (find: (page: Page) => Locator) => async (page: Page) => {
  await openDashboard(page);
  return find(page);
};

const LIST = ["users:list_all"];
const READ = ["policies:read"];

const GATES: Gate[] = [
  { control: "sidebar Users link", permission: "users:list_all", find: onDashboard((p) => navLink(p, "Users")) },
  { control: "sidebar Policies link (read)", permission: "policies:read", or: "policies:create", find: onDashboard((p) => navLink(p, "Policies")) },
  { control: "sidebar Policies link (create)", permission: "policies:create", or: "policies:read", find: onDashboard((p) => navLink(p, "Policies")) },
  { control: "sidebar Permissions link", permission: "permissions:read", find: onDashboard((p) => navLink(p, "Permissions")) },
  { control: "sidebar Rate Limits link", permission: "rate_limits:read", find: onDashboard((p) => navLink(p, "Rate Limits")) },
  { control: "dashboard Users tile", permission: "users:list_all", find: onDashboard((p) => tile(p, "Users")) },
  { control: "dashboard Policies tile", permission: "policies:read", find: onDashboard((p) => tile(p, "Policies")) },
  { control: "dashboard Permissions tile", permission: "permissions:read", find: onDashboard((p) => tile(p, "Permissions")) },
  { control: "dashboard Rate Limits tile", permission: "rate_limits:read", find: onDashboard((p) => tile(p, "Rate Limits")) },
  { control: "dashboard Security Events tile", permission: "security_audit:read", find: onDashboard((p) => tile(p, "Security Events")) },
  { control: "role picker on a user row", permission: "users:assign_role", needs: LIST,
    find: onUsers((p) => p.getByLabel(`Change role for ${ACTIVE_EMAIL}`)) },
  { control: "row Policies button", permission: "policies:read", needs: LIST,
    find: onUsers((p) => userRow(p, ACTIVE_EMAIL).getByRole("button", { name: "Policies" })) },
  { control: "row Permissions button", permission: "permissions:read", needs: LIST,
    find: onUsers((p) => userRow(p, ACTIVE_EMAIL).getByRole("button", { name: "Permissions" })) },
  { control: "Manage passkeys menu item", permission: "users:manage_passkeys", needs: LIST, find: onRowMenu(ACTIVE_EMAIL, "Manage passkeys") },
  { control: "Deactivate menu item", permission: "users:deactivate_any", needs: LIST, find: onRowMenu(ACTIVE_EMAIL, "Deactivate") },
  { control: "Reactivate menu item", permission: "users:reactivate", needs: LIST, find: onRowMenu(DELETED_EMAIL, "Reactivate") },
  { control: "permanent Delete menu item", permission: "users:delete_any", needs: LIST, find: onRowMenu(DELETED_EMAIL, "Delete") },
  { control: "bulk policy button", permission: "policies:assign", needs: LIST, find: onUsers((p) => bulkButton(p, "Assign / revoke policy")) },
  { control: "bulk permission button", permission: "permissions:grant", needs: LIST, find: onUsers((p) => bulkButton(p, "Grant / revoke permission")) },
  { control: "bulk role button", permission: "users:assign_role", needs: LIST, find: onUsers((p) => bulkButton(p, "Set role")) },
  { control: "system option in bulk role dialog", permission: "users:assign_system_role", needs: [...LIST, "users:assign_role"],
    find: async (page) => {
      await openUsers(page);
      await page.getByRole("checkbox", { name: /select row/i }).nth(1).check();
      await bulkButton(page, "Set role").click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.getByRole("switch", { name: "User", exact: true })).toBeVisible();
      return dialog.getByRole("switch", { name: "System", exact: true });
    } },
  { control: "Create Policy button", permission: "policies:create", needs: READ,
    find: onPolicies((p) => p.getByRole("button", { name: "Create Policy" })) },
  { control: "policy Edit button", permission: "policies:update", needs: READ,
    find: onPolicies((p) => p.getByRole("button", { name: "Edit", exact: true }).first()) },
  { control: "policy active switch", permission: "policies:update", needs: READ,
    find: onPolicies((p) => p.getByRole("switch", { name: /^(activate|deactivate)$/i }).first()) },
  { control: "policy Delete button", permission: "policies:delete", needs: READ,
    find: onPolicies((p) => p.getByRole("button", { name: "Delete", exact: true }).first()) },
  { control: "rate-limit Reset button", permission: "rate_limits:reset", needs: ["rate_limits:read"],
    find: async (page) => {
      await page.goto("/rate-limits");
      await expect(page.getByText("127.0.0.1").first()).toBeVisible();
      return page.getByRole("button", { name: "Reset", exact: true }).first();
    } },
];

test.describe("permission-gated controls", () => {
  for (const gate of GATES) {
    test(`${gate.control} is hidden without ${gate.permission}`, async ({ page, isMobile }) => {
      test.skip(isMobile && gate.control.startsWith("sidebar"), "desktop sidebar check");
      await signInWith(page, ALL_PERMISSIONS.filter((permission) => permission !== gate.permission && permission !== gate.or));
      await expect(await gate.find(page)).toHaveCount(0);
    });

    test(`${gate.control} is offered with ${gate.permission}`, async ({ page, isMobile }) => {
      // The sidebar sits in a closed drawer on a phone.
      test.skip(isMobile && gate.control.startsWith("sidebar"), "desktop sidebar check");
      await signInWith(page, [...(gate.needs ?? []), gate.permission]);
      await expect((await gate.find(page)).first()).toBeVisible();
    });
  }

  test("a caller with no row-action permission gets no More actions menu", async ({ page }) => {
    await signInWith(page, LIST);
    await openUsers(page);
    await expect(page.getByRole("button", { name: "More actions" })).toHaveCount(0);
  });

  test("create without read reaches Policies and can create, but sees no policy list", async ({ page }) => {
    await signInWith(page, ["policies:create"]);
    await page.goto("/policies");
    await expect(page.getByRole("button", { name: "Create Policy" })).toBeVisible();
    await expect(page.getByText(RETIRED_POLICY.name, { exact: true })).toHaveCount(0);
  });

  test("reset without read cannot reach Rate Limits", async ({ page }) => {
    await signInWith(page, ["rate_limits:reset"]);
    await page.goto("/rate-limits");
    await expect(page).toHaveURL(/not-authorized/);
  });
});

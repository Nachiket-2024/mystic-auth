import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { act, fireEvent, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { toaster } from "@/ui/toaster/toasterInstance";

import { mock, seed, renderPage, openAccessDialog, SAMPLE_USERS, PERMISSION_CATALOG } from "./userAccessDialogTestSupport";

// Permissions tab: editing the conditions on a permission given directly.

const URL = "/authorization/users/user%40example.com/permissions";
const grant = (id: number, action: string, conditions: Record<string, unknown> | null) => ({
  id, action, resource_type: "users", conditions, is_active: true, assigned_by: null,
});

async function open(permissions: string[]) {
  seed(["users:list_all", "permissions:read", ...permissions]);
  renderPage();
  const user = userEvent.setup();
  const dialog = await openAccessDialog(user, "Permissions", "Permissions");
  await within(dialog).findByText("Read one's own user profile.");
  return { user, dialog };
}

describe("UsersPage access dialog: direct permission conditions", () => {
  beforeEach(() => {
    mock.reset();
    mock.onGet("/users/").reply(200, SAMPLE_USERS);
    mock.onGet("/authorization/permissions/catalog").reply(200, PERMISSION_CATALOG);
    mock.onGet(URL).reply(200, {
      user_email: "user@example.com",
      permissions: [grant(1, "users:list_all", { self_only: true }), grant(2, "users:read_own", null)],
    });
    mock.onPost(URL).reply(200);
  });

  afterEach(async () => {
    await act(async () => {
      toaster.remove();
    });
  });

  it("shows each permission's own conditions and saves the edit to that permission", async () => {
    const { user, dialog } = await open(["permissions:grant", "users:list_all", "users:read_own"]);
    const [first, second] = within(dialog).getAllByRole("button", { name: "Edit conditions" });
    const editor = () => within(dialog).getByRole("textbox", { name: "Edit conditions" });

    await user.click(first);
    expect(editor()).toHaveValue('{"self_only":true}');
    await user.click(second);
    expect(editor()).toHaveValue("");

    fireEvent.change(editor(), { target: { value: '{"self_only": false}' } });
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(mock.history.post.length).toBe(1));
    expect(JSON.parse(mock.history.post[0].data)).toEqual({
      action: "users:read_own", resource_type: "users", conditions: { self_only: false },
    });
  });

  it.each(["not json", "null", "[1]", "5"])("does not save %s", async (text) => {
    const { user, dialog } = await open(["permissions:grant", "users:list_all"]);
    await user.click(within(dialog).getByRole("button", { name: "Edit conditions" }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Edit conditions" }), { target: { value: text } });
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    expect(await within(dialog).findByText("Conditions must be valid JSON")).toBeInTheDocument();
    expect(mock.history.post.length).toBe(0);
  });

  it("opens the editor right after its permission, with the cursor in it", async () => {
    const { user, dialog } = await open(["permissions:grant", "users:list_all", "users:read_own"]);
    const [first] = within(dialog).getAllByRole("button", { name: "Edit conditions" });
    const card = first.closest("[data-permission]") as HTMLElement;

    // The dialog refocuses a clicked tab one frame later; let that run first.
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));

    await user.click(first);

    const editor = within(dialog).getByRole("textbox", { name: "Edit conditions" });
    expect(card.nextElementSibling).toContainElement(editor);
    expect(editor).toHaveFocus();
  });

  it("clears the JSON error as soon as the text is changed", async () => {
    const { user, dialog } = await open(["permissions:grant", "users:list_all"]);
    await user.click(within(dialog).getByRole("button", { name: "Edit conditions" }));
    const editor = within(dialog).getByRole("textbox", { name: "Edit conditions" });
    fireEvent.change(editor, { target: { value: "not json" } });
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    await within(dialog).findByText("Conditions must be valid JSON");

    fireEvent.change(editor, { target: { value: "{}" } });

    expect(within(dialog).queryByText("Conditions must be valid JSON")).toBeNull();
  });

  it("removes the conditions when the text is cleared", async () => {
    const { user, dialog } = await open(["permissions:grant", "users:list_all"]);
    await user.click(within(dialog).getByRole("button", { name: "Edit conditions" }));
    await user.clear(within(dialog).getByRole("textbox", { name: "Edit conditions" }));
    await user.click(within(dialog).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(mock.history.post.length).toBe(1));
    expect(JSON.parse(mock.history.post[0].data)).toEqual({ action: "users:list_all", resource_type: "users" });
  });

  it("offers no edit button without permission to grant", async () => {
    const { dialog } = await open(["users:list_all", "users:read_own"]);
    expect(within(dialog).queryByRole("button", { name: "Edit conditions" })).toBeNull();
  });
});

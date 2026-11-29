import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";

import { Checkbox } from "@/ui/shadcn/checkbox";

// jsdom applies no CSS, so this checks which icon each state hides.
describe("Checkbox partial selection", () => {
    it("is announced as mixed and swaps the checkmark for a dash", () => {
        render(<Checkbox checked="indeterminate" aria-label="Select all" />);

        const box = screen.getByRole("checkbox", { name: "Select all" });
        expect(box).toHaveAttribute("aria-checked", "mixed");
        const indicator = box.querySelector('[data-slot="checkbox-indicator"]');
        expect(indicator).toHaveAttribute("data-state", "indeterminate");
        expect(indicator?.querySelector("svg.lucide-check")).toHaveClass("group-data-[state=indeterminate]/indicator:hidden");
        expect(indicator?.querySelector("svg.lucide-minus")).toHaveClass("hidden");
    });

    it("stays checked, not mixed, when everything is selected", () => {
        render(<Checkbox checked aria-label="Select all" />);

        const box = screen.getByRole("checkbox", { name: "Select all" });
        expect(box).toHaveAttribute("aria-checked", "true");
        expect(box.querySelector('[data-slot="checkbox-indicator"]')).toHaveAttribute("data-state", "checked");
    });
});

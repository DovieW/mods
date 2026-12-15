import type { ComponentProps } from "react";
import { Indicator, Root } from "@radix-ui/react-checkbox";
import { CheckIcon } from "./check-icon";

// Adapted from the shadcn/ui Radix Checkbox registry.
export function Checkbox(props: ComponentProps<typeof Root>) {
  return (
    <Root data-slot="checkbox" {...props}>
      <Indicator data-slot="checkbox-indicator">
        <CheckIcon />
      </Indicator>
    </Root>
  );
}

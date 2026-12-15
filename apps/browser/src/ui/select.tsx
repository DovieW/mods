import { ChevronDown, ChevronUp } from "lucide-react";
import {
  Content,
  Icon,
  Item,
  ItemIndicator,
  ItemText,
  Portal,
  Root,
  ScrollDownButton,
  ScrollUpButton,
  Trigger,
  Value,
  Viewport,
} from "@radix-ui/react-select";
import type { ComponentProps } from "react";
import { CheckIcon } from "./check-icon";

type SelectProps = Pick<
  ComponentProps<typeof Trigger>,
  "id" | "aria-label" | "aria-describedby"
> & {
  options: readonly (readonly [value: string, label: string])[];
  value: string;
  onValueChange: (value: string) => void;
  disabled?: boolean;
  indicator?: React.ReactNode;
  placeholder?: string;
  portalContainer?: HTMLElement | undefined;
};

// Adapted from the shadcn/ui Radix Select registry for labeled settings fields.
export function Select({
  options,
  value,
  onValueChange,
  disabled = false,
  indicator,
  placeholder,
  portalContainer,
  ...trigger
}: SelectProps) {
  return (
    <Root value={value} onValueChange={onValueChange} disabled={disabled}>
      <Trigger data-slot="select-trigger" {...trigger}>
        {indicator}
        <Value data-slot="select-value" placeholder={placeholder} />
        <Icon data-slot="select-chevron">
          <ChevronDown aria-hidden="true" />
        </Icon>
      </Trigger>
      <Portal container={portalContainer}>
        <Content
          data-slot="select-content"
          position="popper"
          align="start"
          sideOffset={4}
          collisionPadding={8}
        >
          <ScrollUpButton data-slot="select-scroll-button">
            <ChevronUp aria-hidden="true" />
          </ScrollUpButton>
          <Viewport data-slot="select-viewport">
            {options.map(([id, label]) => (
              <Item data-slot="select-item" value={id} key={id}>
                <ItemText>{label}</ItemText>
                <ItemIndicator data-slot="select-item-indicator">
                  <CheckIcon />
                </ItemIndicator>
              </Item>
            ))}
          </Viewport>
          <ScrollDownButton data-slot="select-scroll-button">
            <ChevronDown aria-hidden="true" />
          </ScrollDownButton>
        </Content>
      </Portal>
    </Root>
  );
}

import type { RuleScope } from "../core/rules/scope";
import { Checkbox } from "./checkbox";
import { Input } from "./input";
import { Select } from "./select";

type ScopeDraft = Omit<RuleScope, "exceptions"> & { exceptions: string };

export function RuleScopeFields({
  value,
  onChange,
  options,
  typeLabel,
  addressLabel,
  disabled = false,
  forceSubdomains = false,
}: {
  value: ScopeDraft;
  onChange: (change: Partial<ScopeDraft>) => void;
  options: readonly (readonly [string, string])[];
  typeLabel: string;
  addressLabel: string;
  disabled?: boolean;
  forceSubdomains?: boolean;
}) {
  return (
    <>
      <label className="field">
        Match type
        <Select
          aria-label={typeLabel}
          options={options}
          value={value.scope}
          disabled={disabled || options.length === 1}
          onValueChange={(scope) => {
            onChange({ scope: scope as ScopeDraft["scope"] });
          }}
        />
      </label>
      {value.scope !== "any" && (
        <label className="field">
          {value.scope === "domain" ? "Matching domain" : addressLabel}
          <Input
            name="source"
            required
            type={value.scope === "domain" ? "text" : "url"}
            maxLength={1024}
            value={value.source}
            onChange={(event) => {
              onChange({ source: event.target.value });
            }}
          />
        </label>
      )}
      {value.scope === "domain" && (
        <label className="check">
          <Checkbox
            checked={value.subdomains}
            disabled={disabled || forceSubdomains}
            onCheckedChange={(checked) => {
              onChange({ subdomains: checked === true });
            }}
          />
          Include subdomains
        </label>
      )}
      <label className="field">
        Excluded domains and their subdomains
        <Input
          name="exceptions"
          placeholder="example.com, accounts.example.org"
          value={value.exceptions}
          onChange={(event) => {
            onChange({ exceptions: event.target.value });
          }}
        />
      </label>
    </>
  );
}

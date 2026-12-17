/** Select (web) — the browser's own list on a quiet pill: it works with the keyboard and on a phone. */
import { useState } from "react"
import { FONT_SANS } from "../../mca/primitives/fonts"
import { useColors } from "../../mca/primitives/useColors"
import { Ph } from "./Icon"
import { grouped, type SelectProps } from "./Select.types"

export function Select({ label, value, options, onChange, disabled, style, testID }: SelectProps) {
  const c = useColors()
  const [hover, setHover] = useState(false)
  return (
    <span
      style={{
        position: "relative",
        display: "inline-flex",
        alignItems: "center",
        maxWidth: "100%",
        ...(style as object),
      }}
    >
      <select
        data-testid={testID}
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        style={{
          appearance: "none",
          maxWidth: "100%",
          height: 40,
          padding: "0 36px 0 16px",
          border: 0,
          borderRadius: 20,
          background: hover ? c.wash2 : c.wash,
          color: c.text,
          fontFamily: FONT_SANS,
          fontSize: 15,
          cursor: disabled ? "default" : "pointer",
          opacity: disabled ? 0.5 : 1,
          textOverflow: "ellipsis",
        }}
      >
        {grouped(options).map(([group, list]) => {
          const items = list.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))
          return group ? (
            <optgroup key={group} label={group}>
              {items}
            </optgroup>
          ) : (
            items
          )
        })}
      </select>
      <span style={{ position: "absolute", right: 14, pointerEvents: "none", display: "flex" }}>
        <Ph name="caret-down" size={14} color={c.text2} />
      </span>
    </span>
  )
}

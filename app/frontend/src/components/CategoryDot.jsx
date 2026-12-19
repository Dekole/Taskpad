import { CATEGORIES, CATEGORY_COLORS } from "../lib/utils";

// A color circle; work and buy carry a white bold letter (2.4.4 W2/W3).
export function CategoryDot({ value, className = "w-4 h-4 rounded-full", textSize = "text-[10px]" }) {
  const c = CATEGORY_COLORS[value] || CATEGORY_COLORS.gray;
  return (
    <span className={`inline-flex items-center justify-center ${className} ${c.bg}`}>
      {c.letter && <span className={`${textSize} font-bold leading-none text-white`}>{c.letter}</span>}
    </span>
  );
}

export function CategoryPicker({ value, onChange }) {
  return (
    <div className="flex gap-1.5 items-center">
      {CATEGORIES.map((cat) => {
        const { bg, ring, label, letter } = CATEGORY_COLORS[cat];
        return (
          <button
            key={cat}
            type="button"
            onClick={() => onChange(cat)}
            className={`w-5 h-5 rounded-full ${bg} inline-flex items-center justify-center transition-all ${
              value === cat ? `ring-2 ring-offset-1 ${ring} scale-110` : "hover:scale-110"
            }`}
            title={label}
            aria-label={label}
            aria-pressed={value === cat}
          >
            {letter && <span className="text-[11px] font-bold leading-none text-white">{letter}</span>}
          </button>
        );
      })}
    </div>
  );
}

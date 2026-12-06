const monthNames = Array.from({ length: 12 }, (_, index) =>
  new Intl.DateTimeFormat("en-IN", { month: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2000, index, 1)),
  ),
);

const selectStyle = "h-9 rounded-md border border-input bg-background px-2.5 text-sm";

export function MonthYearSelect({
  value,
  currentYear,
  label,
  onChange,
}: {
  value: string;
  currentYear: number;
  label: string;
  onChange: (month: string) => void;
}) {
  const [year, month] = value.split("-");
  const latestYear = Math.max(Number(year), currentYear);
  const earliestYear = Math.min(Number(year), 2000);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        aria-label={`${label} month`}
        className={selectStyle}
        value={month}
        onChange={(event) => onChange(`${year}-${event.target.value}`)}
      >
        {monthNames.map((name, index) => (
          <option key={name} value={String(index + 1).padStart(2, "0")}>
            {name}
          </option>
        ))}
      </select>
      <select
        aria-label={`${label} year`}
        className={selectStyle}
        value={year}
        onChange={(event) => onChange(`${event.target.value}-${month}`)}
      >
        {Array.from(
          { length: latestYear - earliestYear + 1 },
          (_, index) => latestYear - index,
        ).map((option) => (
          <option key={option}>{option}</option>
        ))}
      </select>
    </div>
  );
}

export interface QuickHoursPreset {
  label: string;
  val: string;
}

export const QUICK_HOURS_PRESETS: readonly QuickHoursPreset[] = [
  { label: '15m', val: '0.25' },
  { label: '30m', val: '0.5' },
  { label: '3/4h', val: '0.75' },
  { label: '1h', val: '1' },
  { label: '1,25h', val: '1.25' },
  { label: '1,5h', val: '1.5' },
  { label: '1,75h', val: '1.75' },
  { label: '2h', val: '2' },
] as const;

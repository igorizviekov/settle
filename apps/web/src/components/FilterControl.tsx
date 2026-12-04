import { Grid, Segmented, Select } from 'antd';

/**
 * A single-choice filter: pill buttons where they fit (tablet and up), a dropdown on phones,
 * where a row of pills would overflow the screen.
 */
export function FilterControl<T extends string>(props: {
  value: T;
  onChange: (value: T) => void;
  options: Array<{ label: string; value: T }>;
  label: string;
}) {
  const screens = Grid.useBreakpoint();
  if (!screens.md) {
    return (
      <Select<T>
        value={props.value}
        onChange={props.onChange}
        options={props.options}
        aria-label={props.label}
        style={{ minWidth: 200 }}
      />
    );
  }
  return (
    <Segmented<T> value={props.value} onChange={props.onChange} options={props.options} aria-label={props.label} />
  );
}

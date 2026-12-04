import type { ThemeConfig } from 'antd';

export const colors = {
  navy: '#13273F',
  /** Bright brand mint: non-text accents only (1.96:1 on white). */
  mint: '#2CD19E',
  mintTint: 'rgba(44, 209, 158, 0.12)',
  /** Large headline highlight (3.47:1). */
  mintLarge: '#179C74',
  /** Body-size green text (5.18:1). */
  mintText: '#0E7C5B',
  text: '#262626',
  muted: '#666666',
  surface: '#F6F7F5',
  band: '#FAFAFA',
  hairline: '#ECECEC',
  amber: '#B45309',
  red: '#D92D20',
};

export const theme: ThemeConfig = {
  token: {
    fontFamily: "'Montserrat', system-ui, -apple-system, 'Segoe UI', sans-serif",
    colorPrimary: colors.navy,
    colorLink: colors.navy,
    colorSuccess: colors.mintText,
    colorWarning: colors.amber,
    colorError: colors.red,
    colorInfo: colors.navy,
    // Alert surfaces: AntD derives these from the (dark) brand colours, so set light tints explicitly.
    colorSuccessBg: '#EAF9F4',
    colorSuccessBorder: '#BCEBDB',
    colorInfoBg: '#F2F5F9',
    colorInfoBorder: '#D5DEE9',
    colorWarningBg: '#FFF7ED',
    colorWarningBorder: '#FAD7AE',
    colorErrorBg: '#FEF3F2',
    colorErrorBorder: '#FBCFCB',
    // Hover and selected rows in dropdowns, menus and selects: light brand tints instead of the
    // dark grey AntD derives from navy.
    controlItemBgHover: colors.surface,
    controlItemBgActive: colors.mintTint,
    controlItemBgActiveHover: 'rgba(44, 209, 158, 0.18)',
    controlOutline: 'rgba(44, 209, 158, 0.25)',
    colorText: colors.text,
    colorTextSecondary: colors.muted,
    colorTextHeading: colors.navy,
    colorBorderSecondary: colors.hairline,
    colorBgLayout: '#FFFFFF',
    borderRadius: 12,
    borderRadiusLG: 18,
    borderRadiusSM: 8,
    controlHeight: 40,
    controlHeightLG: 48,
    fontSize: 15,
    boxShadowSecondary: '0 10px 20px 3px rgba(0, 0, 0, 0.05)',
  },
  components: {
    // Room for the status icons in the order history (done / in progress / failed).
    Timeline: { dotSize: 20 },
    Select: {
      optionSelectedBg: colors.mintTint,
      optionSelectedColor: colors.navy,
      optionSelectedFontWeight: 600,
      optionActiveBg: colors.surface,
      activeBorderColor: colors.navy,
      hoverBorderColor: colors.navy,
    },
    Button: {
      borderRadius: 999,
      borderRadiusLG: 999,
      borderRadiusSM: 999,
      fontWeight: 700,
      primaryShadow: 'none',
      defaultShadow: 'none',
    },
    Tag: { borderRadiusSM: 999 },
    Segmented: {
      borderRadius: 999,
      borderRadiusSM: 999,
      borderRadiusLG: 999,
      borderRadiusXS: 999, // the small size (header market picker) rounds its items with XS
      trackBg: '#F2F3F1',
      itemSelectedBg: colors.navy,
      itemSelectedColor: '#FFFFFF',
      itemColor: colors.navy,
      itemHoverColor: colors.navy,
    },
    Card: { borderRadiusLG: 18 },
    Modal: { borderRadiusLG: 18 },
    Steps: { dotSize: 10 },
  },
};

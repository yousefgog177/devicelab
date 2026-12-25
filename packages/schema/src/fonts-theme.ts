/**
 * Browser font defaults and harvested theme values (plans/03 section 1.10, plans/12 sections 1 and 4): the field
 * schemas shared by the fonts and theme profile sections (sections.ts) and the fonts and theme part files (parts.ts).
 *
 * This is their single definition. Both modules call {@link fontsThemeSchemas}, and each call builds a fresh set of
 * schema instances. That is deliberate: the part schemas carry registry ids (`.meta({ id })`, added in parts.ts) and
 * the section schemas do not, and z.toJSONSchema (`reused: 'ref'`) decides what to hoist into `$defs` by schema
 * instance, so sharing one instance set between sections and parts would change the exported JSON Schema.
 *
 * This module imports neither sections.ts nor parts.ts, so parts.ts importing sections.ts stays cycle-free.
 */
import * as z from 'zod';

const ENGINE_FAMILY_KEYS = ['chromium', 'gecko', 'webkit'] as const;
/** One optional entry per engine family (`chromium`, `gecko`, `webkit`). */
function perEngineFamily<T extends z.ZodType>(value: T) {
  return z.strictObject(
    Object.fromEntries(ENGINE_FAMILY_KEYS.map((f) => [f, value.optional()])) as {
      [K in (typeof ENGINE_FAMILY_KEYS)[number]]: z.ZodOptional<T>;
    },
  );
}

/** Builds the fonts and theme field schemas, without registry ids. Every call returns new instances. */
export function fontsThemeSchemas() {
  /** Ordered font family candidates: the first installed family wins. */
  const FontFamilyList = z.array(z.string().min(1)).min(1);
  /** CSS generic family name (`serif`, `sans-serif`, `monospace`, `system-ui`, `emoji`, ...) or Chromium's `standard`. */
  const GenericName = z.string().regex(/^[a-z][a-z-]*$/, 'expected a generic family name');
  /** Script key as the source names it: browser font-settings scripts (`simplified_han`) or ISO 15924 with a tag (`Hani-ja`). */
  const ScriptKey = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]*$/, 'expected a script key');

  /** Default family candidates per generic, per engine family. */
  const FontGenerics = perEngineFamily(z.record(GenericName, FontFamilyList));
  /** Generic used when a page sets no font-family, per engine family. */
  const FontDefaultGeneric = perEngineFamily(GenericName);
  /** Per-script default family candidates per generic (browser font settings), per engine family. */
  const FontPerScript = perEngineFamily(z.record(ScriptKey, z.record(GenericName, FontFamilyList)));
  /** Harvested fallback chain per script, per engine family. */
  const FontFallback = perEngineFamily(z.record(ScriptKey, FontFamilyList));

  /** CSS system colour name (`Canvas`, `AccentColor`, ...) -> computed value. */
  const SystemColorMap = z.record(z.string().min(1), z.string());
  /** System colours per colour scheme. */
  const ThemeColorSchemes = z.strictObject({ light: SystemColorMap.optional(), dark: SystemColorMap.optional() });
  /** System colours of each Windows contrast theme (forced colours). */
  const ThemeContrastThemes = z.strictObject({
    aquatic: SystemColorMap.optional(),
    desert: SystemColorMap.optional(),
    dusk: SystemColorMap.optional(),
    'night-sky': SystemColorMap.optional(),
  });

  const CssPx = z.number().min(0);
  /** Top, right, bottom, left in CSS px (CSS shorthand order; 1 to 4 values). */
  const BoxSides = z.array(z.number()).min(1).max(4);
  const ColorPair = z.strictObject({ background: z.string().optional(), color: z.string().optional() });
  /** Focus ring, selection and caret appearance. */
  const ThemeFocusAndSelection = z.strictObject({
    focusRing: z
      .strictObject({
        color: z.string().optional(),
        width: CssPx.optional(),
        style: z.string().optional(),
        offset: z.number().optional(),
      })
      .optional(),
    selection: ColorPair.optional(),
    inactiveSelection: ColorPair.optional(),
    caret: z.strictObject({ color: z.string().optional(), width: CssPx.optional() }).optional(),
  });

  /** Layout metrics of one control in one state, in CSS px; other numeric metrics are kept under their own names. */
  const ControlMetrics = z
    .object({
      width: CssPx.optional(),
      height: CssPx.optional(),
      margin: BoxSides.optional(),
      padding: BoxSides.optional(),
      border: BoxSides.optional(),
      paddingInline: z.array(z.number()).length(2).optional(),
      baseline: z.number().optional(),
    })
    .catchall(z.union([z.number(), z.array(z.number())]));
  /** Control selector (`button`, `input[type=checkbox]`, `select`) -> state (`default`, `hover`, `focus-visible`, ...) -> metrics. */
  const ThemeControls = z.record(z.string().min(1), z.record(z.string().min(1), ControlMetrics));

  /** Scrollbar style and the content-box width it takes. */
  const ThemeScrollbar = z.strictObject({
    style: z.enum(['classic', 'overlay']).optional(),
    /** Thickness in CSS px for `scrollbar-width: auto`. */
    thickness: CssPx.optional(),
    arrows: z.boolean().optional(),
    autoHide: z.boolean().optional(),
    takesContentWidth: z.boolean().optional(),
    /** Content-box width taken, in CSS px, per `scrollbar-width` value and for `scrollbar-gutter: stable`. */
    contentWidth: z
      .strictObject({
        auto: CssPx.optional(),
        thin: CssPx.optional(),
        none: CssPx.optional(),
        gutterStable: CssPx.optional(),
      })
      .optional(),
  });

  return {
    FontFamilyList,
    FontGenerics,
    FontDefaultGeneric,
    FontPerScript,
    FontFallback,
    SystemColorMap,
    ThemeColorSchemes,
    ThemeContrastThemes,
    ThemeFocusAndSelection,
    ControlMetrics,
    ThemeControls,
    ThemeScrollbar,
  };
}

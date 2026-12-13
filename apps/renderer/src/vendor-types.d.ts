/**
 * Type boundary for the vendor helpers the Renderer loads at runtime.
 *
 * The bundler resolves these specifiers to the patched OMP source tree (see
 * `vite.config.ts`), but `tsc` must not type-check that whole tree: it is
 * authored for the vendor's own tsconfig and produces thousands of errors
 * under Studio's stricter `exactOptionalPropertyTypes`. Declare only the
 * surface this app calls; the vendor implementation stays the single source
 * of runtime behavior.
 */

/** Common shape of the native form fields passed to the vendor answer helpers. */
interface VendorChoiceField {
  readonly kind: "choice";
  readonly required: boolean;
  readonly multi?: boolean | undefined;
  readonly other?: boolean | undefined;
  readonly options: ReadonlyArray<{ readonly value: string; readonly disabled?: boolean | undefined }>;
}

interface VendorTextField {
  readonly kind: "text";
  readonly required: boolean;
  readonly type?: string | undefined;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly minLength?: number | undefined;
  readonly maxLength?: number | undefined;
  readonly pattern?: string | undefined;
}

type VendorFormField = VendorChoiceField | VendorTextField;

type VendorFormValue = string | number | boolean | string[];

declare module "@oh-my-pi/pi-tui/html-form/data" {
  export const OTHER_LABEL: string;
  export interface FormAnswer {
    readonly name: string;
    readonly question: string;
    readonly answer: string;
  }
  export function choiceValue(field: VendorChoiceField, checked: ReadonlySet<number>, other?: string): string | string[] | undefined;
  export function textValue(field: VendorTextField, text: string): string | number;
  export function fieldError(field: VendorFormField, value: VendorFormValue | undefined): string | undefined;
  export function formAnswers(
    form: {
      readonly fields: ReadonlyArray<VendorFormField & { readonly name: string; readonly question: string }>;
      readonly cards?: ReadonlyArray<{ readonly name: string; readonly yes: string; readonly no: string }> | undefined;
      readonly sections?: readonly unknown[] | undefined;
      readonly hidden?: readonly (readonly [string, string])[] | undefined;
    },
    data: Readonly<Record<string, VendorFormValue | boolean>>,
  ): FormAnswer[];
}

declare module "@oh-my-pi/pi-tui/html-form/model" {
  export function spansText(spans: readonly { readonly text: string }[]): string;
}

declare module "@omp-vendor/svg-source" {
  export function closePartialSvg(source: string): string | null;
  export function prepareSvg(svg: string, palette: Readonly<Record<string, string>>): string;
}

declare module "@omp-vendor/auto-graph/table-data" {
  /** Opaque table analysis; the app only forwards it to the chart planner. */
  export interface TableAnalysis {
    readonly columns: readonly unknown[];
  }
  export function analyzeTable(header: readonly string[], rows: readonly (readonly string[])[]): TableAnalysis;
}

declare module "@omp-vendor/auto-graph/chart-plan" {
  import type { TableAnalysis } from "@omp-vendor/auto-graph/table-data";
  /** Opaque chart plan produced by the vendor heuristics, in table order. */
  export interface ChartPlan {
    readonly kind: string;
  }
  /** Opaque chart specification consumed by the SVG renderer. */
  export interface ChartSpec {
    readonly kind: string;
    readonly categories: readonly string[];
    readonly series: readonly unknown[];
  }
  export function planChart(table: TableAnalysis): ChartPlan | undefined;
  export function buildChart(table: TableAnalysis, plan: ChartPlan): ChartSpec | undefined;
  export function worthCharting(spec: ChartSpec): boolean;
}

declare module "@omp-vendor/auto-graph/chart-svg" {
  import type { ChartSpec } from "@omp-vendor/auto-graph/chart-plan";
  export function renderChartSvg(spec: ChartSpec): string;
}

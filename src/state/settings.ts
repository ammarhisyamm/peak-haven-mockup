import type { Unit } from '../constants/presets';
import type { Paper } from '../lib/print/ink';

/** Lighting moods: 'softbox' is the built-in photo studio, the rest are drei environment presets. */
export type EnvironmentPreset = 'softbox' | 'city' | 'studio' | 'apartment' | 'lobby' | 'sunset' | 'warehouse' | 'dawn';

export const ENVIRONMENTS: { id: EnvironmentPreset; label: string }[] = [
  { id: 'softbox', label: 'Photo studio' },
  { id: 'city', label: 'City' },
  { id: 'studio', label: 'Studio' },
  { id: 'apartment', label: 'Soft room' },
  { id: 'lobby', label: 'Lobby' },
  { id: 'sunset', label: 'Sunset' },
  { id: 'warehouse', label: 'Warehouse' },
  { id: 'dawn', label: 'Dawn' },
];

/** Viewer and export preferences. Not part of undo history. */
export interface ViewSettings {
  transparentBg: boolean;
  bgColor: string;
  /** Gradient, pattern or realistic scene behind the model (lib/backdrops.ts); null for a plain background. */
  backdrop: string | null;
  /** How far props of the 3D scene were dragged from their place, by index, in units of the product's radius. */
  propMoves: Record<number, [number, number]>;
  environment: EnvironmentPreset;
  lightIntensity: number;
  shadows: boolean;
  shadowOpacity: number;
  autoRotate: boolean;
  exportEdge: number;
  exportFormat: 'png' | 'jpg';
  unit: Unit;
}

/** MOQZUNO palette: Midnight Ink, Electric Lime, Hyper Violet, Soft Canvas, Pop Coral, Pure White. */
export const BACKGROUND_SWATCHES = ['#151529', '#caff5c', '#7657ff', '#f5f3ee', '#ff7868', '#ffffff'];

export const DEFAULT_SETTINGS: ViewSettings = {
  transparentBg: true,
  bgColor: BACKGROUND_SWATCHES[0],
  backdrop: null,
  propMoves: {},
  environment: 'softbox',
  lightIntensity: 1,
  shadows: true,
  shadowOpacity: 0.9,
  autoRotate: false,
  exportEdge: 3840,
  exportFormat: 'png',
  unit: 'mm',
};

/** How the CMYK file for the printer is made. */
export interface PrintSetup {
  paper: Paper;
  /** Page width in mm; null keeps the file's own size. */
  width: number | null;
  /** Bleed that is already part of the design, in mm. */
  bleed: number;
  cropMarks: boolean;
  blackOnly: boolean;
  flatten: boolean;
  /** Print the colour corrections made on the mockup too. */
  useCorrections: boolean;
}

export const DEFAULT_PRINT: PrintSetup = {
  paper: 'coated',
  width: null,
  bleed: 0,
  cropMarks: false,
  blackOnly: true,
  flatten: false,
  useCorrections: true,
};

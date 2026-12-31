export interface SettingEntry {
  id: string;
  title: string;
  detail: string;
}

/** What global search knows about the Settings page. Add a line here with every new setting. */
export const SETTINGS_INDEX: readonly SettingEntry[] = [
  { id: 'learning', title: 'Learning', detail: 'Guided, on demand or off, for everything or one studio. Lessons, help, education.' },
  { id: 'theme', title: 'Theme', detail: 'Dark, light, high contrast or same as the phone. Appearance, colours.' },
  { id: 'motion', title: 'Motion', detail: 'Reduce animation.' },
  { id: 'rendering', title: 'Rendering quality', detail: 'Automatic, full or reduced. Graphics, 3D, animation.' },
  { id: 'performance', title: 'Performance', detail: 'Performance (battery saver), Balanced or High Fidelity. Background work.' },
  { id: 'benchmark', title: 'Performance test', detail: 'Measure how fast CircuitForge runs on this phone. Benchmark, speed.' },
  { id: 'offline', title: 'Offline copy', detail: 'Keep the app on this device. Updates, internet.' },
  { id: 'units', title: 'Units', detail: 'Millimetres or mils.' },
  { id: 'studio', title: 'Each studio', detail: 'What a studio shows first.' },
  { id: 'storage', title: 'Storage', detail: 'Space used, and keeping data on this device.' },
];

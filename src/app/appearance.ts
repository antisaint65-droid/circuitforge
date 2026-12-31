import type { DeviceResourceManager } from '@/shared/resources/manager';
import { preference } from '@/shared/settings/model';
import type { SettingsStore } from '@/shared/settings/store';

/**
 * Applies theme, motion and render quality to the page. CSS does the rest, so
 * changing any of them redraws nothing in React.
 */
export function applyAppearance(settings: SettingsStore, resources: DeviceResourceManager): void {
  const root = document.documentElement;
  const prefersLight = window.matchMedia('(prefers-color-scheme: light)');
  const apply = () => {
    const current = settings.getState().settings;
    const theme = preference(current, 'theme');
    root.dataset.theme = theme === 'system' ? (prefersLight.matches ? 'light' : 'dark') : theme;
    root.dataset.motion = preference(current, 'motion');
    const { renderQuality, renderEased } = resources.budget();
    root.dataset.quality = renderEased && renderQuality === 'full' ? 'reduced' : renderQuality;
    const ground = getComputedStyle(root).getPropertyValue('--color-ground').trim();
    document.body.style.background = ground;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', ground);
  };
  apply();
  settings.subscribe(apply);
  resources.subscribe(apply);
  prefersLight.addEventListener('change', apply);
}

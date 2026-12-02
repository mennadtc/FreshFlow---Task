import { DatePipe, isPlatformBrowser } from '@angular/common';
import { Component, DestroyRef, OnInit, PLATFORM_ID, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { ShelfLifeBasis } from './core/domain/eligibility';
import { I18nService } from './core/i18n/i18n.service';
import { FreshFlowStore } from './core/state/fresh-flow.store';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, DatePipe],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App implements OnInit {
  readonly store = inject(FreshFlowStore);
  readonly i18n = inject(I18nService);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly destroyRef = inject(DestroyRef);

  readonly showSimDrawer = signal(false);
  private syncTimer: ReturnType<typeof setInterval> | null = null;

  ngOnInit(): void {
    void this.store.loadAll();

    if (isPlatformBrowser(this.platformId)) {
      this.destroyRef.onDestroy(() => {
        if (this.syncTimer) clearInterval(this.syncTimer);
      });
    }
  }

  toggleAutoSync(): void {
    const next = !this.store.autoSyncEnabled();
    this.store.autoSyncEnabled.set(next);
    if (!isPlatformBrowser(this.platformId)) return;

    if (this.syncTimer) {
      clearInterval(this.syncTimer);
      this.syncTimer = null;
    }
    if (next) {
      this.syncTimer = setInterval(() => {
        if (!this.store.mutating()) void this.store.loadAll(true);
      }, 10_000);
    }
  }

  onBasisChange(event: Event): void {
    const value = (event.target as HTMLSelectElement).value as ShelfLifeBasis;
    void this.store.setShelfLifeBasis(value);
  }

  onToggleConflicts(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    void this.store.toggleVersionConflicts(checked);
  }
}

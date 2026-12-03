import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { FreshFlowApi } from './core/api/fresh-flow-api';
import { MockApiService } from './core/api/mock-api.service';
import { App } from './app';
import { routes } from './app.routes';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter(routes), { provide: FreshFlowApi, useExisting: MockApiService }],
    }).compileComponents();
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('should render FreshFlow header and multi-page navigation', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent).toContain('FreshFlow');
    expect(compiled.textContent).toContain('Overview');
    expect(compiled.textContent).toContain('Orders');
    expect(compiled.textContent).toContain('Inventory & Expiry');
    expect(compiled.textContent).toContain('Fulfillment & Subs');
    expect(compiled.textContent).toContain('Customers & Pricing');
  });

  it('switches to Arabic (RTL) and translates multi-page navigation labels', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();

    const compiled = fixture.nativeElement as HTMLElement;
    const langBtn = compiled.querySelector('button[aria-label="Switch language"]') as HTMLButtonElement;
    expect(langBtn).toBeTruthy();
    langBtn.click();
    fixture.detectChanges();

    expect(compiled.querySelector('.shell')?.getAttribute('dir')).toBe('rtl');
    expect(compiled.textContent).toContain('نظرة عامة');
    expect(compiled.textContent).toContain('الطلبات');
    expect(compiled.textContent).toContain('المخزون والصلاحية');
    expect(compiled.textContent).toContain('الشحن والاستبدالات');
    expect(compiled.textContent).toContain('العملاء والأسعار');
  });

  it('renders pop-up notification dialog in both English and Arabic', async () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    fixture.detectChanges();
    await fixture.whenStable();

    await app.store.setShelfLifeBasis('DELIVERY_DATE');
    fixture.detectChanges();

    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('.popup-modal')).toBeTruthy();
    expect(compiled.textContent).toContain('Notice');
    expect(compiled.textContent).toContain('DELIVERY_DATE');

    app.i18n.setLang('ar');
    fixture.detectChanges();
    expect(compiled.textContent).toContain('إشعار النظام');
    expect(compiled.textContent).toContain('حسناً');
  });
});

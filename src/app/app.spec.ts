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

  it('should render FreshFlow header and navigation', async () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('h1')?.textContent).toContain('FreshFlow');
    expect(compiled.textContent).toContain('Orders & Allocation');
    expect(compiled.textContent).toContain('Inventory & Expiry');
    expect(compiled.textContent).toContain('Customers & Pricing');
  });
});

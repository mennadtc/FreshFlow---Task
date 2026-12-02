import { Routes } from '@angular/router';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'overview' },
  {
    path: 'overview',
    loadComponent: () => import('./features/overview/overview-page.component').then((m) => m.OverviewPageComponent),
    title: 'FreshFlow · Overview',
  },
  {
    path: 'orders',
    loadComponent: () => import('./features/orders/orders-page.component').then((m) => m.OrdersPageComponent),
    title: 'FreshFlow · Orders',
  },
  {
    path: 'orders/:id',
    loadComponent: () =>
      import('./features/orders/order-detail-page.component').then((m) => m.OrderDetailPageComponent),
    title: 'FreshFlow · Order Details',
  },
  {
    path: 'inventory',
    loadComponent: () => import('./features/inventory/inventory-page.component').then((m) => m.InventoryPageComponent),
    title: 'FreshFlow · Inventory & Expiry',
  },
  {
    path: 'fulfillment',
    loadComponent: () =>
      import('./features/fulfillment/fulfillment-page.component').then((m) => m.FulfillmentPageComponent),
    title: 'FreshFlow · Fulfillment & Substitutions',
  },
  {
    path: 'customers',
    loadComponent: () => import('./features/customers/customers-page.component').then((m) => m.CustomersPageComponent),
    title: 'FreshFlow · Customers & Pricing',
  },
  { path: '**', redirectTo: 'overview' },
];

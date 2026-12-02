import { Routes } from '@angular/router';
import { CustomersPageComponent } from './features/customers/customers-page.component';
import { InventoryPageComponent } from './features/inventory/inventory-page.component';
import { OrdersPageComponent } from './features/orders/orders-page.component';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'orders' },
  { path: 'orders', component: OrdersPageComponent, title: 'FreshFlow · Orders & Allocation' },
  { path: 'inventory', component: InventoryPageComponent, title: 'FreshFlow · Inventory & Expiry' },
  { path: 'customers', component: CustomersPageComponent, title: 'FreshFlow · Customers & Pricing' },
  { path: '**', redirectTo: 'orders' },
];

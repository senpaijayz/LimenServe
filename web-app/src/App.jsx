import { Suspense, lazy, useEffect } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router';
import PublicLayout from './components/layout/PublicLayout';
import PageLoader from './components/ui/PageLoader';
import PageLoadBoundary from './components/ui/PageLoadBoundary';
import { ToastProvider } from './components/ui/Toast';
import { AuthProvider } from './context/AuthContext';
import { CartProvider } from './context/CartContext';
import { ThemeProvider } from './context/ThemeContext';
import ThemeToggle from './components/ui/ThemeToggle';
import { queryClient } from './lib/queryClient';
import { recordRouteLoad } from './observability/performance';

const MainLayout = lazy(() => import('./components/layout/MainLayout'));
const LoginPage = lazy(() => import('./modules/auth/pages/LoginPage'));
const ForgotPasswordPage = lazy(() => import('./modules/auth/pages/ForgotPasswordPage'));
const ResetPasswordCodePage = lazy(() => import('./modules/auth/pages/ResetPasswordCodePage'));
const ResetPasswordPage = lazy(() => import('./modules/auth/pages/ResetPasswordPage'));
const RecoveryEmailVerificationPage = lazy(() => import('./modules/auth/pages/RecoveryEmailVerificationPage'));
const AccountSecurityPage = lazy(() => import('./modules/auth/pages/AccountSecurityPage'));
const AdminDashboard = lazy(() => import('./modules/dashboard/pages/TaskDashboard'));
const InventoryList = lazy(() => import('./modules/inventory/pages/InventoryList'));
const PriceListManager = lazy(() => import('./modules/inventory/pages/PriceListManager'));
const ReceiveStock = lazy(() => import('./modules/inventory/pages/ReceiveStock'));
const CustomerSearch = lazy(() => import('./modules/customers/pages/CustomerSearch'));
const CustomerWorkspace = lazy(() => import('./modules/customers/pages/CustomerWorkspace'));
const SupplierOrders = lazy(() => import('./modules/inventory/pages/SupplierOrders'));
const SupplierOrderEditor = lazy(() => import('./modules/inventory/pages/SupplierOrderEditor'));
const SupplierOrderDetail = lazy(() => import('./modules/inventory/pages/SupplierOrderDetail'));
const InventoryLogs = lazy(() => import('./modules/inventory/pages/InventoryLogs'));
const ProductManagement = lazy(() => import('./modules/products/pages/ProductManagement'));
const SupplierManagement = lazy(() => import('./modules/suppliers/pages/SupplierManagement'));
const POSTerminal = lazy(() => import('./modules/pos/pages/POSTerminal'));
const QuoteBuilder = lazy(() => import('./modules/quotation/pages/QuoteBuilder'));
const ServiceOrderList = lazy(() => import('./modules/services/pages/ServiceOrderList'));
const ServiceOrderNew = lazy(() => import('./modules/services/pages/ServiceOrderNew'));
const ServiceOrderDetails = lazy(() => import('./modules/services/pages/ServiceOrderDetails'));
const ServiceSchedule = lazy(() => import('./modules/services/pages/ServiceSchedule'));
const SalesReport = lazy(() => import('./modules/reports/pages/SalesReport'));
const InventoryReport = lazy(() => import('./modules/reports/pages/InventoryReport'));
const UserManagement = lazy(() => import('./modules/users/pages/UserManagement'));
const CmsAdmin = lazy(() => import('./modules/cms/pages/CmsAdmin'));
const Locator3DAdmin = lazy(() => import('./modules/locator3d/pages/Locator3DAdmin'));

const PublicHome = lazy(() => import('./modules/public/pages/PublicHome'));
const PublicCatalog = lazy(() => import('./modules/public/pages/PublicCatalog'));
const PublicEstimate = lazy(() => import('./modules/public/pages/PublicEstimate'));
const PublicAbout = lazy(() => import('./modules/public/pages/PublicAbout'));
const PublicServiceOrders = lazy(() => import('./modules/public/pages/PublicServiceOrders'));
const PublicCmsPage = lazy(() => import('./modules/public/pages/PublicCmsPage'));

function WorkspaceRouteFallback({ title = 'Loading workspace' }) {
  return (
    <div className="space-y-6 animate-pulse">
      <div className="overflow-hidden rounded-2xl border border-primary-200 bg-white p-6 shadow-sm">
        <div className="h-4 w-40 rounded-full bg-primary-200" />
        <div className="mt-4 h-10 w-72 rounded-2xl bg-primary-100" />
        <div className="mt-3 h-4 w-96 max-w-full rounded-full bg-primary-100" />
        <p className="mt-6 text-sm font-medium text-primary-500">{title}</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="h-36 rounded-2xl border border-primary-200 bg-white shadow-sm" />
        ))}
      </div>
      <div className="grid gap-6 xl:grid-cols-[1.5fr_1fr]">
        <div className="h-80 rounded-2xl border border-primary-200 bg-white shadow-sm" />
        <div className="h-80 rounded-2xl border border-primary-200 bg-white shadow-sm" />
      </div>
    </div>
  );
}

function renderRoute(Component, fallback) {
  return (
    <PageLoadBoundary resetKey={Component}>
      <Suspense fallback={fallback}>
        <Component />
      </Suspense>
    </PageLoadBoundary>
  );
}

function RoutePerformanceTracker() {
  const location = useLocation();

  useEffect(() => {
    const schedule = window.requestAnimationFrame || ((callback) => window.setTimeout(callback, 0));
    const cancel = window.cancelAnimationFrame || window.clearTimeout;
    const frame = schedule(() => recordRouteLoad(location.pathname));
    return () => cancel(frame);
  }, [location.pathname]);

  return null;
}

function App() {
  return (
    <BrowserRouter>
      <RoutePerformanceTracker />
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <ThemeProvider>
            <CartProvider>
              <ToastProvider>
                <Routes>
                  <Route element={<PublicLayout />}>
                    <Route path="/" element={renderRoute(PublicHome, <PageLoader />)} />
                    <Route path="/home" element={<Navigate to="/" replace />} />
                    <Route path="/catalog" element={renderRoute(PublicCatalog, <PageLoader />)} />
                    <Route path="/estimate" element={renderRoute(PublicEstimate, <PageLoader />)} />
                    <Route path="/service-orders" element={renderRoute(PublicServiceOrders, <PageLoader />)} />
                    <Route path="/about" element={renderRoute(PublicAbout, <PageLoader />)} />
                    <Route path="/:slug" element={renderRoute(PublicCmsPage, <PageLoader />)} />
                  </Route>

                <Route path="/login" element={renderRoute(LoginPage, <PageLoader />)} />
                <Route path="/forgot-password" element={renderRoute(ForgotPasswordPage, <PageLoader />)} />
                <Route path="/reset-password-code" element={renderRoute(ResetPasswordCodePage, <PageLoader />)} />
                <Route path="/administrator-recovery" element={renderRoute(ResetPasswordCodePage, <PageLoader />)} />
                <Route path="/reset-password" element={renderRoute(ResetPasswordPage, <PageLoader />)} />
                <Route path="/verify-recovery-email" element={renderRoute(RecoveryEmailVerificationPage, <PageLoader />)} />

                <Route element={renderRoute(MainLayout, <PageLoader />)}>
                  <Route path="/settings/security" element={renderRoute(AccountSecurityPage, <WorkspaceRouteFallback title="Loading account security" />)} />
                  <Route path="/dashboard" element={renderRoute(AdminDashboard, <WorkspaceRouteFallback title="Loading dashboard" />)} />
                  <Route path="/customers" element={renderRoute(CustomerSearch, <WorkspaceRouteFallback title="Loading customer search" />)} />
                  <Route path="/customers/:customerId" element={renderRoute(CustomerWorkspace, <WorkspaceRouteFallback title="Loading customer history" />)} />
                  <Route path="/inventory" element={renderRoute(InventoryList, <WorkspaceRouteFallback title="Loading inventory" />)} />
                  <Route path="/inventory/pricelists" element={renderRoute(PriceListManager, <WorkspaceRouteFallback title="Loading pricelists" />)} />
                  <Route path="/inventory/receive" element={renderRoute(ReceiveStock, <WorkspaceRouteFallback title="Loading stock receiving" />)} />
                  <Route path="/inventory/replenishment/*" element={<Navigate to="/inventory" replace />} />
                  <Route path="/inventory/follow-ups/*" element={<Navigate to="/inventory" replace />} />
                  <Route path="/inventory/orders" element={renderRoute(SupplierOrders, <WorkspaceRouteFallback title="Loading supplier orders" />)} />
                  <Route path="/inventory/orders/new" element={renderRoute(SupplierOrderEditor, <WorkspaceRouteFallback title="Loading order draft" />)} />
                  <Route path="/inventory/orders/:id/edit" element={renderRoute(SupplierOrderEditor, <WorkspaceRouteFallback title="Loading order draft" />)} />
                  <Route path="/inventory/orders/:id" element={renderRoute(SupplierOrderDetail, <WorkspaceRouteFallback title="Loading supplier order" />)} />
                  <Route path="/inventory/logs" element={renderRoute(InventoryLogs, <WorkspaceRouteFallback title="Loading inventory logs" />)} />
                  <Route path="/products" element={renderRoute(ProductManagement, <WorkspaceRouteFallback title="Loading products" />)} />
                  <Route path="/suppliers" element={renderRoute(SupplierManagement, <WorkspaceRouteFallback title="Loading suppliers" />)} />
                  <Route path="/pos" element={renderRoute(POSTerminal, <WorkspaceRouteFallback title="Loading point of sale" />)} />
                  <Route path="/quotation" element={renderRoute(QuoteBuilder, <WorkspaceRouteFallback title="Loading quotation builder" />)} />
                  <Route path="/services" element={renderRoute(ServiceOrderList, <WorkspaceRouteFallback title="Loading service orders" />)} />
                  <Route path="/services/new" element={renderRoute(ServiceOrderNew, <WorkspaceRouteFallback title="Loading service intake" />)} />
                  <Route path="/services/schedule" element={renderRoute(ServiceSchedule, <WorkspaceRouteFallback title="Loading workshop schedule" />)} />
                  <Route path="/services/:orderId" element={renderRoute(ServiceOrderDetails, <WorkspaceRouteFallback title="Loading service order" />)} />
                  <Route path="/reports" element={renderRoute(SalesReport, <WorkspaceRouteFallback title="Loading reports" />)} />
                  <Route path="/reports/sales" element={renderRoute(SalesReport, <WorkspaceRouteFallback title="Loading reports" />)} />
                  <Route path="/reports/inventory" element={renderRoute(InventoryReport, <WorkspaceRouteFallback title="Loading inventory report" />)} />
                  <Route path="/users" element={renderRoute(UserManagement, <WorkspaceRouteFallback title="Loading user management" />)} />
                  <Route path="/cms" element={renderRoute(CmsAdmin, <WorkspaceRouteFallback title="Loading CMS workspace" />)} />
                  <Route path="/locator-3d" element={renderRoute(Locator3DAdmin, <WorkspaceRouteFallback title="Loading 3D locator" />)} />
                  <Route path="/reservations/*" element={<Navigate to="/dashboard" replace />} />
                </Route>

                <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
                <ThemeToggle />
              </ToastProvider>
            </CartProvider>
          </ThemeProvider>
        </AuthProvider>
      </QueryClientProvider>
    </BrowserRouter>
  );
}

export default App;

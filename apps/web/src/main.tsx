import '@fontsource/montserrat/400.css';
import '@fontsource/montserrat/500.css';
import '@fontsource/montserrat/600.css';
import '@fontsource/montserrat/700.css';
import '@fontsource/montserrat/800.css';
import './styles.css';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp, Button, ConfigProvider, Result } from 'antd';
import enGB from 'antd/locale/en_GB';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Route, Routes } from 'react-router';
import { Layout } from './components/Layout';
import { CataloguePage } from './pages/CataloguePage';
import { CheckoutPage } from './pages/CheckoutPage';
import { OrderPage } from './pages/OrderPage';
import { OrdersPage } from './pages/OrdersPage';
import { UiProvider } from './store';
import { theme } from './theme';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: true },
  },
});

function NotFound() {
  return (
    <Result
      status="404"
      title="Page not found"
      extra={
        <Link to="/">
          <Button type="primary">Back to the shop</Button>
        </Link>
      }
    />
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ConfigProvider theme={theme} locale={enGB}>
      {/* At most two toasts at once, at the bottom; older ones are replaced by newer ones. */}
      <AntApp notification={{ maxCount: 2, placement: 'bottom', stack: false }}>
        <QueryClientProvider client={queryClient}>
          <BrowserRouter>
            <UiProvider>
              <Layout>
                <Routes>
                  <Route path="/" element={<CataloguePage />} />
                  <Route path="/checkout" element={<CheckoutPage />} />
                  <Route path="/account/orders" element={<OrdersPage />} />
                  <Route path="/account/orders/:id" element={<OrderPage />} />
                  <Route path="*" element={<NotFound />} />
                </Routes>
              </Layout>
            </UiProvider>
          </BrowserRouter>
        </QueryClientProvider>
      </AntApp>
    </ConfigProvider>
  </StrictMode>,
);

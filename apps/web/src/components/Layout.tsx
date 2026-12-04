import { Avatar, Badge, Button, Drawer, Dropdown, Flex, Grid, Segmented } from 'antd';
import { useToast } from '../toast';
import { LogOut, Menu, Package, ShoppingBag, User } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link, NavLink, useNavigate } from 'react-router';
import { useMe, useSignOut } from '../api';
import { MARKETS, useBasket, useMarket, useUi } from '../store';
import { colors } from '../theme';
import { BasketDrawer } from './BasketDrawer';
import { SignInModal } from './SignInModal';
import { PageContainer, Wordmark } from './ui';

function initials(name: string) {
  return name
    .split(' ')
    .map((p) => p[0])
    .slice(0, 2)
    .join('');
}

function MarketPicker() {
  const market = useMarket();
  if (market.locked) {
    return (
      <span style={{ fontSize: 13, color: colors.muted, whiteSpace: 'nowrap' }}>
        {market.country === 'GB' ? 'UK' : 'Ireland'} · {market.currency === 'GBP' ? '£' : '€'}
      </span>
    );
  }
  return (
    <Segmented
      size="small"
      value={market.country}
      onChange={(v) => market.setMarket(MARKETS[v as 'GB' | 'IE'])}
      options={[
        { label: 'UK · £', value: 'GB' },
        { label: 'IE · €', value: 'IE' },
      ]}
      aria-label="Shopping market"
    />
  );
}

function Header() {
  const screens = Grid.useBreakpoint();
  const { data: me } = useMe();
  const { count } = useBasket();
  const ui = useUi();
  const signOut = useSignOut();
  const navigate = useNavigate();
  const message = useToast();
  const [menuOpen, setMenuOpen] = useState(false);
  const desktop = screens.md;

  const navLink = (to: string, label: string) => (
    <NavLink
      to={to}
      end
      onClick={() => setMenuOpen(false)}
      style={({ isActive }) => ({
        color: colors.navy,
        fontWeight: isActive ? 700 : 500,
        fontSize: 14,
        textDecoration: 'none',
        padding: '6px 4px',
        borderBottom: `2px solid ${isActive ? colors.mint : 'transparent'}`,
      })}
    >
      {label}
    </NavLink>
  );

  const account = me ? (
    <Dropdown
      trigger={['click']}
      menu={{
        items: [
          {
            key: 'orders',
            icon: <Package size={16} />,
            label: 'My orders',
            onClick: () => navigate('/account/orders'),
          },
          {
            key: 'signout',
            icon: <LogOut size={16} />,
            label: 'Sign out',
            onClick: () =>
              signOut.mutate(undefined, {
                onSuccess: () => message.success('Signed out'),
              }),
          },
        ],
      }}
    >
      <Button type="text" style={{ paddingInline: 6 }} aria-label={`Account: ${me.name}`}>
        <Flex align="center" gap={8}>
          <Avatar size={30} style={{ background: colors.navy, fontSize: 12, fontWeight: 700 }}>
            {initials(me.name)}
          </Avatar>
          {desktop && <span style={{ fontWeight: 600 }}>{me.name.split(' ')[0]}</span>}
        </Flex>
      </Button>
    </Dropdown>
  ) : (
    <Button
      type="text"
      onClick={ui.openSignIn}
      icon={<User size={16} />}
      style={{ fontWeight: 600 }}
      aria-label="Sign in"
    >
      {desktop ? 'Sign in' : null}
    </Button>
  );

  return (
    <div
      style={{
        position: 'sticky',
        top: 0,
        zIndex: 100,
        padding: '12px 0',
        // Transparent wrapper: only the floating bar is drawn, so content scrolls past it with no hard edge.
        // Clicks pass through the empty margins to the page underneath.
        pointerEvents: 'none',
      }}
    >
      <PageContainer>
        <Flex
          align="center"
          justify="space-between"
          gap={12}
          style={{
            pointerEvents: 'auto',
            background: '#fff',
            borderRadius: 16,
            boxShadow: '0 10px 20px 3px rgba(0, 0, 0, 0.05)',
            padding: '10px 12px 10px 20px',
          }}
        >
          <Flex align="center" gap={32}>
            <Link to="/" aria-label="Settle home" style={{ display: 'flex' }}>
              <Wordmark />
            </Link>
            {desktop && (
              <Flex gap={24} align="center">
                {navLink('/', 'Shop')}
                {me && navLink('/account/orders', 'My orders')}
              </Flex>
            )}
          </Flex>
          <Flex align="center" gap={desktop ? 12 : 4}>
            {desktop && <MarketPicker />}
            {account}
            <Badge
              count={count}
              color={colors.mint}
              offset={[-4, 4]}
              styles={{ indicator: { color: colors.navy, fontWeight: 700 } }}
            >
              <Button
                type="primary"
                onClick={ui.openBasket}
                icon={<ShoppingBag size={16} />}
                aria-label={`Basket, ${count} items`}
              >
                {desktop ? 'Basket' : null}
              </Button>
            </Badge>
            {!desktop && (
              <Button type="text" icon={<Menu size={20} />} onClick={() => setMenuOpen(true)} aria-label="Open menu" />
            )}
          </Flex>
        </Flex>
      </PageContainer>
      <Drawer
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        placement="right"
        size={280}
        title={<Wordmark size={22} />}
      >
        <Flex vertical gap={20}>
          {navLink('/', 'Shop')}
          {me && navLink('/account/orders', 'My orders')}
          <MarketPicker />
        </Flex>
      </Drawer>
    </div>
  );
}

function Footer() {
  return (
    <footer style={{ background: colors.band, borderTop: `1px solid ${colors.hairline}`, marginTop: 72 }}>
      <PageContainer>
        <Flex
          justify="space-between"
          align="center"
          wrap
          gap={12}
          style={{ padding: '28px 0', fontSize: 13, color: colors.muted }}
        >
          <Flex align="center" gap={12}>
            <Wordmark size={20} />
            <span>Furniture and tech for the way you live and work</span>
          </Flex>
          <span>Settle is a demo store · payments are simulated</span>
        </Flex>
      </PageContainer>
    </footer>
  );
}

export function Layout({ children }: { children: ReactNode }) {
  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <Header />
      <main style={{ flex: 1, paddingTop: 16 }}>{children}</main>
      <Footer />
      <SignInModal />
      <BasketDrawer />
    </div>
  );
}

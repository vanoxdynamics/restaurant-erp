import React, { useState } from 'react';
import { View } from 'react-native';
import { StaffRole } from '@repo/shared-utils';
import { ApparelApp } from '../apparel/ApparelApp';
import { useBusiness } from '../business';
import { KitchenHome } from '../components/KitchenHome';
import { WrongApp } from '../components/WrongApp';
import { BillScreen } from '../screens/BillScreen';
import { BillsScreen } from '../screens/BillsScreen';
import { DayEndScreen } from '../screens/DayEndScreen';
import { HardwareApp } from '../hardware/HardwareApp';
import { KotPrinterScreen } from '../screens/KotPrinterScreen';
import { OpenSalesScreen } from './OpenSalesScreen';
import { QuickSaleScreen } from './QuickSaleScreen';
import { useSessionStore } from '../stores/sessionStore';

type RetailRoute =
  | { name: 'sale' }
  | { name: 'open' }
  | { name: 'bill'; orderId: string; title: string; fromBills?: boolean }
  | { name: 'bills' }
  | { name: 'printer' }
  | { name: 'dayend' };

/**
 * The retail app (cafés, grocery, general retail): one counter that sells, bills, takes payment and prints. It has no tables,
 * floor or waiters; those belong to the restaurant apps. Billing, payments, printing and day end are the shared screens.
 */
export function RetailMain(): React.JSX.Element {
  const [route, setRoute] = useState<RetailRoute>({ name: 'sale' });
  const business = useBusiness();
  const role = useSessionStore((s) => s.user?.role);
  const sale = () => setRoute({ name: 'sale' });
  const bills = () => setRoute({ name: 'bills' });

  if (!business.ready) return <View style={{ flex: 1 }} />;
  if (business.category === 'restaurant') return <WrongApp expected="restaurant" />;
  // Dress and hardware shops run their own modules, with their own counter screens.
  if (business.category === 'apparel') return <ApparelApp />;
  if (business.category === 'hardware') return <HardwareApp />;
  // A café's kitchen staff work from the kitchen display, as in a restaurant; they never see the counter.
  if (role === StaffRole.KITCHEN) return <KitchenHome />;

  switch (route.name) {
    case 'bill':
      return <BillScreen orderId={route.orderId} title={route.title} onBack={route.fromBills ? bills : sale} onDone={route.fromBills ? bills : sale} />;
    case 'bills':
      return <BillsScreen onBack={sale} onOpenBill={(orderId, title) => setRoute({ name: 'bill', orderId, title, fromBills: true })} />;
    case 'open':
      return (
        <OpenSalesScreen onBack={sale} onAllBills={bills} onOpenBill={(orderId, title) => setRoute({ name: 'bill', orderId, title })} />
      );
    case 'printer':
      return <KotPrinterScreen onBack={sale} />;
    case 'dayend':
      return <DayEndScreen onBack={sale} />;
    default:
      return (
        <QuickSaleScreen
          onBill={(orderId, title) => setRoute({ name: 'bill', orderId, title })}
          onOpenBills={() => setRoute({ name: 'open' })}
          onPrinter={() => setRoute({ name: 'printer' })}
          onDayEnd={() => setRoute({ name: 'dayend' })}
        />
      );
  }
}

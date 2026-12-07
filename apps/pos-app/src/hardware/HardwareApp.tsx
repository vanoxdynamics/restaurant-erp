import React, { useEffect, useState } from 'react';
import { useSessionStore } from '../stores/sessionStore';
import { DayEndScreen } from '../screens/DayEndScreen';
import { KotPrinterScreen } from '../screens/KotPrinterScreen';
import { AccountsScreen } from './AccountsScreen';
import { DayScreen } from './DayScreen';
import { EstimatesScreen } from './EstimatesScreen';
import { PayScreen } from './PayScreen';
import { ReturnsScreen } from './ReturnsScreen';
import { SaleScreen } from './SaleScreen';
import { useHardwareCartStore } from './hardwareCartStore';

type HardwareRoute =
  | { name: 'sale' }
  | { name: 'pay'; saleId: string; fromEstimate?: boolean }
  | { name: 'estimates' }
  | { name: 'accounts' }
  | { name: 'returns' }
  | { name: 'today' }
  | { name: 'printer' }
  | { name: 'dayend' };

/**
 * The hardware shop counter: sell, pay (cash, card, UPI, cheque, bank transfer, on account), estimates, customer accounts,
 * returns, today's report for managers, printer settings and day end (the shared cash day and printer screens).
 */
export function HardwareApp(): React.JSX.Element {
  const [route, setRoute] = useState<HardwareRoute>({ name: 'sale' });
  const sale = () => setRoute({ name: 'sale' });

  const staffId = useSessionStore((s) => s.user?.id);
  useEffect(() => {
    if (staffId) void useHardwareCartStore.getState().openFor(staffId);
  }, [staffId]);

  switch (route.name) {
    case 'pay':
      return (
        <PayScreen
          saleId={route.saleId}
          onBack={sale}
          onDone={() => {
            // A sale made from an estimate never used the cart: leave whatever is being rung up alone.
            if (!route.fromEstimate) useHardwareCartStore.getState().clear();
            sale();
          }}
          onCancelled={() => {
            if (!route.fromEstimate) useHardwareCartStore.getState().setPendingSale(null);
            sale();
          }}
        />
      );
    case 'estimates':
      return <EstimatesScreen onBack={sale} onEdit={sale} onSale={(saleId) => setRoute({ name: 'pay', saleId, fromEstimate: true })} />;
    case 'accounts':
      return <AccountsScreen onBack={sale} />;
    case 'returns':
      return <ReturnsScreen onBack={sale} />;
    case 'today':
      return <DayScreen onBack={sale} />;
    case 'printer':
      return <KotPrinterScreen onBack={sale} />;
    case 'dayend':
      return <DayEndScreen onBack={sale} />;
    default:
      return (
        <SaleScreen
          onSale={(saleId) => setRoute({ name: 'pay', saleId })}
          onEstimates={() => setRoute({ name: 'estimates' })}
          onAccounts={() => setRoute({ name: 'accounts' })}
          onReturns={() => setRoute({ name: 'returns' })}
          onToday={() => setRoute({ name: 'today' })}
          onPrinter={() => setRoute({ name: 'printer' })}
          onDayEnd={() => setRoute({ name: 'dayend' })}
        />
      );
  }
}

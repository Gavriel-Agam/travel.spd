import { useTripData } from '@/hooks/useTripData';
import { useT } from '@/i18n';
import { goBack } from '@/lib/nav';
import { PaymentMethodsEditor } from '@/ui/PaymentMethodsEditor';
import { InfoTip } from '@/ui/InfoTip';
import { Card, Screen, Text } from '@/ui/primitives';
import { Topbar } from '@/ui/Topbar';

/** Settings › Payment methods: the trip's list, the same one the expense form offers. */
export default function Payments() {
  const { t } = useT();
  const { trip } = useTripData();
  return (
    <Screen>
      <Topbar
        title={t('payment.manage')}
        onBack={() => goBack('/settings')}
        titleAfter={
          <InfoTip label={t('payment.infoA11y')}>
            <Text>{t('payment.manageHint')}</Text>
          </InfoTip>
        }
      />
      {trip ? (
        <Card>
          <PaymentMethodsEditor trip={trip} />
        </Card>
      ) : null}
    </Screen>
  );
}

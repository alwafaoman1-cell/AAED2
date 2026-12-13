import { useTranslation } from 'react-i18next';
import { ClipboardCheck,ShieldCheck,Wallet,Wrench } from 'lucide-react';
import { Button } from '@/components/ui/button';
import '@/lib/i18n/vehicleIntakeWizard';

export interface VehicleEntryStartChoicesProps {
  channel:'cash'|'insurance'|null;
  purpose:'workshop'|'inspection'|null;
  channelLocked?:boolean;
  purposeLocked?:boolean;
  onChannelChange:(channel:'cash'|'insurance')=>void;
  onPurposeChange:(purpose:'workshop'|'inspection')=>void;
}
export function VehicleEntryStartChoices({channel,purpose,channelLocked=false,purposeLocked=false,onChannelChange,onPurposeChange}:VehicleEntryStartChoicesProps){
  const {t}=useTranslation();
  return <div className="space-y-4">
    <section className="space-y-3" aria-label={t('vehicleIntakeWizard.purposeTitle')}>
      <h2 className="text-lg font-semibold">{t('vehicleIntakeWizard.purposeTitle')}</h2>
      <div className="grid gap-3 sm:grid-cols-2">{(['workshop','inspection'] as const).map(kind=>{
        const Icon=kind==='workshop'?Wrench:ClipboardCheck;
        return <Button key={kind} type="button" disabled={purposeLocked} variant={purpose===kind?'default':'outline'} aria-pressed={purpose===kind} className="h-auto min-h-20 justify-start gap-3 whitespace-normal p-3 text-start" onClick={()=>onPurposeChange(kind)}>
          <Icon className="size-6 shrink-0" aria-hidden="true"/>
          <span className="min-w-0 space-y-1"><span className="block font-semibold">{t(`vehicleIntakeWizard.${kind}`)}</span><span className="block text-xs font-normal">{t(`vehicleIntakeWizard.${kind}Hint`)}</span></span>
        </Button>;
      })}</div>
    </section>
    <section className="space-y-2 border-t pt-3" aria-label={t('vehicleIntakeWizard.channelTitle')}>
      <h2 className="text-sm font-semibold">{t('vehicleIntakeWizard.channelTitle')}</h2>
      <div className="grid grid-cols-2 gap-2">{(['insurance','cash'] as const).map(kind=>{
        const Icon=kind==='insurance'?ShieldCheck:Wallet;
        return <Button key={kind} type="button" disabled={channelLocked} variant={channel===kind?'default':'outline'} aria-pressed={channel===kind} className="min-h-11 gap-2 whitespace-normal" onClick={()=>onChannelChange(kind)}><Icon className="size-4 shrink-0" aria-hidden="true"/>{t(`vehicleIntakeWizard.${kind}`)}</Button>;
      })}</div>
    </section>
  </div>;
}

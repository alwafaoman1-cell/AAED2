// @vitest-environment jsdom
import {act,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {MemoryRouter} from 'react-router-dom';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import type {PropsWithChildren} from 'react';
import type {WorkOrder} from '@/lib/workOrdersStore';
import type {VehicleDeliveryReceiptDraft} from '@/lib/vehicleDeliveryReceipt';
import i18n from '@/i18n';

const mocks=vi.hoisted(()=>({
  load:vi.fn(),history:vi.fn(),save:vi.fn(),finalize:vi.fn(),
  link:vi.fn(),canLink:vi.fn(),build:vi.fn(),error:vi.fn(),success:vi.fn(),
}));
vi.mock('@/hooks/useWorkflowRequirements',()=>({useWorkflowRequirements:()=>({requirementsEnabled:true})}));
vi.mock('@/lib/vehicleDeliveryReceipt',()=>({loadVehicleDeliveryReceiptDraft:mocks.load,listVehicleHandoverHistory:mocks.history,saveVehicleDeliveryReceiptDraft:mocks.save,finalizeVehicleDeliveryReceipt:mocks.finalize,
  linkLegacyVehicleDeliveryReceiptDraft:mocks.link,buildDeliveryReceiptData:mocks.build,DEFAULT_HANDOVER_DECLARATION_AR:'إقرار تجريبي',DEFAULT_HANDOVER_DECLARATION_EN:'Test declaration',getDefaultDeliveryWarrantyNotes:()=>'',getDeliveredDateInputValue:()=>'2026-11-07',getDeliveredTimeInputValue:()=>'12:30:00',combineDeliveryDateTime:(date:string,time:string)=>`${date}T${time}+04:00`}));
vi.mock('@/lib/permissions',()=>({isAdminOrManager:mocks.canLink}));
vi.mock('sonner',()=>({toast:{error:mocks.error,success:mocks.success,info:vi.fn(),warning:vi.fn()}}));
vi.mock('@/lib/workOrderInvoiceSync',()=>({isInsuranceWorkOrder:()=>true,syncWorkOrderInvoiceFromExpenses:vi.fn()}));
vi.mock('@/lib/salesStore',()=>({salesStore:{getAll:()=>[]}}));
vi.mock('@/lib/pdfGenerator',()=>({getVehicleDeliveryReceiptHtml:()=>'<p>Saved handover preview</p>'}));
vi.mock('@/lib/vehicleMediaUrls',()=>({resolveImageReferences:async()=>[]}));
vi.mock('@/integrations/supabase/client',()=>({supabase:{from:vi.fn()}}));
vi.mock('@/components/PdfPreviewDialog',()=>({default:({open}:{open:boolean})=>open?<div>Saved handover preview</div>:null}));
vi.mock('@/components/vehicle-entry/VehicleIntakeReceiptForOrder',()=>({default:()=>null}));
vi.mock('@/components/ui/responsive-dialog',()=>({
  ResponsiveDialog:({children}:PropsWithChildren)=> <div>{children}</div>,
  ResponsiveDialogHeader:({children}:PropsWithChildren)=><div>{children}</div>,
  ResponsiveDialogTitle:({children}:PropsWithChildren)=><h2>{children}</h2>,
  ResponsiveDialogFooter:({children}:PropsWithChildren)=><div>{children}</div>,
}));
import VehicleDeliveryReceiptDialog from '@/components/workorders/VehicleDeliveryReceiptDialog';
const order={id:'WO-I-26-0001',cloudId:'00000000-0000-4000-8000-000000000001',customer:'Synthetic visitor',plate:'QA 1',status:'جاهز للتسليم',partsNeeded:[]} as WorkOrder;
function show(){return render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><VehicleDeliveryReceiptDialog open order={order} presentation="page" onOpenChange={vi.fn()}/></MemoryRouter></QueryClientProvider>);}
beforeEach(async()=>{
  vi.resetAllMocks();
  mocks.history.mockResolvedValue([]);
  mocks.canLink.mockReturnValue(true);
  mocks.build.mockReturnValue({plateNumber:'QA 1',workOrderNumber:order.id,date:'2026-11-07',deliveryPhotoUrls:[]});
  vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue(null);
  await i18n.changeLanguage('ar');
});
afterEach(()=>vi.restoreAllMocks());
describe('handover draft read before editing',()=>{
  it('does not expose recipient fields before a delayed cloud draft finishes reading',async()=>{
    let resolve!:(value:null)=>void;
    mocks.load.mockReturnValue(new Promise<null>(done=>{resolve=done;}));show();
    expect(screen.queryByText('رقم هوية المستلم')).toBeNull();
    expect(mocks.save).not.toHaveBeenCalled();expect(mocks.finalize).not.toHaveBeenCalled();
    await act(async()=>resolve(null));
    const label=await screen.findByText('رقم هوية المستلم');
    expect(screen.queryByText('رقم التسليم')).toBeNull();
    const input=label.parentElement!.querySelector('input')!;
    fireEvent.change(input,{target:{value:'QA-TEST-ID'}});
    expect(input.value).toBe('QA-TEST-ID');expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button',{name:'حفظ المسودة'}).parentElement!.className).toContain('sm:flex-wrap');
  });
  it('keeps a failed read explicit and blocks editing until a successful retry',async()=>{
    mocks.load.mockRejectedValueOnce(new Error('Synthetic read failure'));show();
    await screen.findByText('Synthetic read failure');expect(screen.queryByText('رقم هوية المستلم')).toBeNull();
    mocks.load.mockResolvedValueOnce(null);fireEvent.click(screen.getByRole('button',{name:'إعادة قراءة المسودة'}));
    await screen.findByText('رقم هوية المستلم');expect(mocks.load).toHaveBeenCalledTimes(2);
    expect(mocks.save).not.toHaveBeenCalled();expect(mocks.finalize).not.toHaveBeenCalled();
  });
  it.each([
    ['ar','نموذج خروج وتسليم المركبة','رقم التسليم'],
    ['en','Vehicle Exit & Handover Form','Delivery number'],
  ])('places the saved delivery number in the header in %s',async(language,title,label)=>{
    await i18n.changeLanguage(language);
    mocks.load.mockResolvedValue({recordId:'handover',receiptNumber:'HND-2026-0042',status:'finalized'});
    show();
    const heading=await screen.findByRole('heading',{name:new RegExp(title)});
    const header=within(heading.parentElement!);
    expect(header.getByText(label)).toBeVisible();
    expect(header.getByText('HND-2026-0042')).toHaveAttribute('dir','ltr');
    expect(mocks.save).not.toHaveBeenCalled();
  });
});

describe('recovering the original signed handover draft',()=>{
  const draft = {
    recordId: '00000000-0000-4000-8000-000000000002',
    status: 'draft',
    visitId: null,
    requiresVisitLink: true,
    date: '2026-11-07',
    deliveredAt: '2026-11-07T12:30:00+04:00',
    receiverName: 'QA saved recipient',
    receiverIdNumber: 'QA-TEST-ID',
    signatureMethod: 'electronic',
    signatureDataUrl: 'data:image/png;base64,QA-saved-signature',
  } as VehicleDeliveryReceiptDraft;
  const linked = {
    ...draft, visitId:'00000000-0000-4000-8000-000000000003', requiresVisitLink:false,
  };
  const saveButton = () => screen.getByRole('button',{name:'حفظ المسودة'});
  const finalizeButton = () => screen.queryByRole('button',{name:'اعتماد الخروج والتسليم'});
  const linkButton = () => screen.findByRole('button',{name:'ربط المسودة بالزيارة'});

  it('only links the signed draft on a manager action, preserves its signature, and never finalizes automatically',async()=>{
    let resolveLink!:(value:VehicleDeliveryReceiptDraft)=>void;
    mocks.load.mockResolvedValue(draft);
    mocks.link.mockReturnValue(new Promise<VehicleDeliveryReceiptDraft>(done=>{resolveLink=done;}));
    mocks.save.mockResolvedValue(linked);
    show();

    const button=await linkButton();
    expect(saveButton()).toBeDisabled();
    expect(finalizeButton()).toBeNull();
    fireEvent.click(screen.getByRole('button',{name:'معاينة وطباعة الإقرار'}));
    await screen.findByText('Saved handover preview');
    expect(mocks.build).toHaveBeenCalledWith(order,expect.objectContaining({
      recordId:draft.recordId,signatureDataUrl:draft.signatureDataUrl,
    }));
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.finalize).not.toHaveBeenCalled();

    fireEvent.click(button);
    fireEvent.click(button);
    expect(mocks.link).toHaveBeenCalledTimes(1);
    expect(mocks.link).toHaveBeenCalledWith(
      {id:order.cloudId,orderNumber:order.displayNumber},
      expect.objectContaining({recordId:draft.recordId,signatureDataUrl:draft.signatureDataUrl}),
    );
    expect(saveButton()).toBeDisabled();
    expect(finalizeButton()).toBeNull();
    await act(async()=>resolveLink(linked));
    expect(await screen.findByRole('button',{name:'اعتماد الخروج والتسليم'})).toBeEnabled();
    expect(saveButton()).toBeEnabled();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.finalize).not.toHaveBeenCalled();
    expect(mocks.success).toHaveBeenCalledWith(expect.stringContaining('تم ربط المسودة'));

    await act(async()=>fireEvent.click(saveButton()));
    expect(mocks.save).toHaveBeenCalledWith(
      {id:order.cloudId,orderNumber:order.displayNumber},
      expect.objectContaining({recordId:draft.recordId,signatureDataUrl:draft.signatureDataUrl}),
    );
    expect(mocks.finalize).not.toHaveBeenCalled();
  });

  it('does not expose linking for a role without manager permissions',async()=>{
    mocks.canLink.mockReturnValue(false);
    mocks.load.mockResolvedValue(draft);
    show();
    await screen.findByText(/توجد مسودة محضر تسليم محفوظة لهذا الأمر/);
    expect(screen.queryByRole('button',{name:'ربط المسودة بالزيارة'})).toBeNull();
    expect(saveButton()).toBeDisabled();
    expect(finalizeButton()).toBeNull();
    expect(mocks.link).not.toHaveBeenCalled();
    expect(mocks.finalize).not.toHaveBeenCalled();
  });

  it('keeps the same draft read-only and the repair retryable when linking fails',async()=>{
    mocks.load.mockResolvedValue(draft);
    mocks.link.mockRejectedValue(new Error('QA link failed'));
    show();
    fireEvent.click(await linkButton());

    await waitFor(()=>expect(mocks.error).toHaveBeenCalledWith('QA link failed'));
    expect(await linkButton()).toBeEnabled();
    expect(saveButton()).toBeDisabled();
    expect(finalizeButton()).toBeNull();
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.finalize).not.toHaveBeenCalled();
  });
});

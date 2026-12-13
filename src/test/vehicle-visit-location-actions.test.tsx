// @vitest-environment jsdom
import {act,render,screen,fireEvent,waitFor,within} from '@testing-library/react';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {beforeEach,describe,it,expect,vi} from 'vitest';
import i18n from '@/i18n';
const mocks=vi.hoisted(()=>({role:true,manager:false,changed:vi.fn(),detail:vi.fn(),returned:vi.fn(),arrival:vi.fn(),managerLocation:vi.fn(),completeIntake:vi.fn()}));
vi.mock('@/contexts/AuthContext',()=>({useAuth:()=>({hasRole:(...roles:string[])=>mocks.role&&(mocks.manager||roles.some(role=>['insurance','supervisor'].includes(role)))})}));
vi.mock('@/lib/vehicleVisitLifecycle',async original=>({...await original<object>(),getVehicleVisitDetail:mocks.detail,registerVehicleVisitArrival:mocks.arrival}));
vi.mock('@/lib/vehicleInspectionRelease',async original=>({...await original<object>(),markInspectionVehicleReturned:mocks.returned}));
vi.mock('@/pages/vehicle-entry/VehicleInspectionReleasePage',()=>({default:()=> <div>Canonical temporary release form</div>}));
import {VehicleVisitLocationPanel} from '@/components/vehicle-entry/VehicleVisitLocationPanel';
const inside:any={entry:{id:'entry',vehicle_id:'vehicle',vehicle_location:'داخل الورشة'},stage:'arrived',operationalStage:'arrived',reviewReason:null,hasFinalHandover:false,releases:[]};
const preliminary={...inside,entry:{...inside.entry,updated_at:'2026-11-08T08:00:00Z',vehicle_location:'مع العميل',vehicle_condition:{visit_purpose:'inspection',preliminary_inspection:true,arrival_confirmation:'pending'}}};
const preliminaryInside={...preliminary,entry:{...preliminary.entry,vehicle_location:'داخل الورشة',vehicle_condition:{...preliminary.entry.vehicle_condition,arrival_confirmation:'confirmed',arrival_confirmation_at:'2026-11-08T08:00:00Z'}}};
function show(visit=inside,managerAction=false){render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false},mutations:{retry:false}}})}><VehicleVisitLocationPanel visit={visit} onChanged={mocks.changed} onManagerLocation={managerAction?mocks.managerLocation:undefined} onCompleteIntake={mocks.completeIntake}/></QueryClientProvider>);}
beforeEach(async()=>{vi.clearAllMocks();mocks.role=true;mocks.manager=false;mocks.changed.mockResolvedValue(undefined);await i18n.changeLanguage('en');});
describe('canonical location choices',()=>{
 it('opens the release document instead of directly changing custody when With customer is selected',async()=>{
  show();fireEvent.click(screen.getByRole('button',{name:'Inspection and temporary release'}));await screen.findByText('Canonical temporary release form');
  expect(mocks.returned).not.toHaveBeenCalled();expect(mocks.arrival).not.toHaveBeenCalled();expect(mocks.changed).not.toHaveBeenCalled();
 });
 it('requires physical arrival confirmation and cloud readback before a temporary-release return',async()=>{
  const outside={...inside,entry:{...inside.entry,vehicle_location:'مع العميل'},hasSignedTemporaryRelease:true,releases:[{id:'release',status:'signed',returned_at:null}]};
  mocks.detail.mockResolvedValueOnce(outside).mockResolvedValueOnce({...inside,releases:[{id:'release',status:'signed',returned_at:'2026-11-08T12:00:00Z'}]});
  mocks.returned.mockResolvedValue({returned_at:'2026-11-08T12:00:00Z'});show(outside);
  fireEvent.click(screen.getByRole('button',{name:'In workshop'}));
  const save=screen.getByRole('button',{name:'Register actual workshop arrival'});expect(save.hasAttribute('disabled')).toBe(true);
  fireEvent.click(screen.getByLabelText('I confirm the vehicle has physically arrived'));fireEvent.click(save);
  await waitFor(()=>expect(mocks.returned).toHaveBeenCalledWith('release'));await waitFor(()=>expect(mocks.changed).toHaveBeenCalledTimes(1));
 });
 it('registers the preliminary visit’s actual arrival and opens intake only after a successful refresh',async()=>{
  mocks.manager=true;
  let finishRefresh!:()=>void;
  mocks.arrival.mockResolvedValueOnce(undefined);
  mocks.changed.mockImplementationOnce(()=>new Promise<void>(resolve=>{finishRefresh=resolve;}));
  show(preliminary,true);
  fireEvent.click(screen.getByRole('button',{name:'Register arrival and complete intake'}));
  const dialog=within(screen.getByRole('dialog'));
  const save=dialog.getByRole('button',{name:'Register arrival and complete intake'});
  expect(save).toBeDisabled();
  fireEvent.click(dialog.getByLabelText('I confirm the vehicle has physically arrived'));
  fireEvent.click(save);
  await waitFor(()=>expect(mocks.changed).toHaveBeenCalledTimes(1));
  expect(mocks.arrival).toHaveBeenCalledExactlyOnceWith('entry','2026-11-08T08:00:00Z',expect.any(String));
  expect(mocks.managerLocation).not.toHaveBeenCalled();
  expect(mocks.completeIntake).not.toHaveBeenCalled();
  await act(async()=>finishRefresh());
  await waitFor(()=>expect(mocks.completeIntake).toHaveBeenCalledTimes(1));
 });
 it('keeps the intake editor closed when actual arrival cannot be read back',async()=>{
  mocks.arrival.mockResolvedValueOnce(undefined);
  mocks.changed.mockRejectedValueOnce(new Error('Arrival refresh failed'));
  show(preliminary);
  fireEvent.click(screen.getByRole('button',{name:'Register arrival and complete intake'}));
  const dialog=within(screen.getByRole('dialog'));
  fireEvent.click(dialog.getByLabelText('I confirm the vehicle has physically arrived'));
  fireEvent.click(dialog.getByRole('button',{name:'Register arrival and complete intake'}));
  await waitFor(()=>expect(mocks.changed).toHaveBeenCalledTimes(2));
  expect(mocks.arrival).toHaveBeenCalledTimes(1);
  expect(mocks.completeIntake).not.toHaveBeenCalled();
 });
 it('can resume completion after arrival without re-registering it or opening a release',()=>{
  show(preliminaryInside);
  expect(screen.queryByRole('button',{name:'Inspection and temporary release'})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Complete vehicle intake'}));
  expect(mocks.completeIntake).toHaveBeenCalledTimes(1);
  expect(mocks.arrival).not.toHaveBeenCalled();
 });
 it('returns to the canonical location actions after physical intake is saved',async()=>{
  show({...preliminaryInside,entry:{...preliminaryInside.entry,vehicle_condition:{...preliminaryInside.entry.vehicle_condition,physical_intake_completed:true}}});
  expect(screen.queryByRole('button',{name:'Complete vehicle intake'})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'Inspection and temporary release'}));
  await screen.findByText('Canonical temporary release form');
  expect(mocks.arrival).not.toHaveBeenCalled();
 });
 it('does not offer a writable custody choice to an unauthorized role',()=>{
  mocks.role=false;show();expect(screen.getByRole('button',{name:/With customer/}).hasAttribute('disabled')).toBe(true);
  expect(mocks.arrival).not.toHaveBeenCalled();expect(mocks.returned).not.toHaveBeenCalled();
 });
 it('routes either location choice on an active later stage to the same manager correction without a custody write',()=>{
  mocks.manager=true;show({...inside,stage:'ready',operationalStage:'ready'},true);
  fireEvent.click(screen.getByRole('button',{name:'With customer'}));fireEvent.click(screen.getByRole('button',{name:'In workshop'}));
  expect(mocks.managerLocation.mock.calls).toEqual([['with_customer'],['in_workshop']]);
  expect(mocks.arrival).not.toHaveBeenCalled();expect(mocks.returned).not.toHaveBeenCalled();expect(mocks.changed).not.toHaveBeenCalled();
 });
 it('keeps the canonical release flow for a supervisor even when a manager callback exists',async()=>{
  show(inside,true);fireEvent.click(screen.getByRole('button',{name:'Inspection and temporary release'}));
  await screen.findByText('Canonical temporary release form');expect(mocks.managerLocation).not.toHaveBeenCalled();
 });
 it('does not reopen delivered visits through manager location choices',()=>{
  mocks.manager=true;show({...inside,stage:'delivered',operationalStage:'delivered',hasFinalHandover:true},true);
  expect(screen.queryByRole('group',{name:'Choose actual location'})).toBeNull();expect(mocks.managerLocation).not.toHaveBeenCalled();
 });
});

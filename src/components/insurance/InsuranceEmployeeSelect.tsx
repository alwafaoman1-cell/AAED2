import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useInsuranceEmployees } from "@/hooks/useInsuranceEmployees";
import { useTranslation } from "react-i18next";

interface Props {
  id?: string;
  companyId?: string | null;
  value?: string | null;
  onChange: (employeeId: string | null) => void;
  placeholder?: string;
  disabled?: boolean;
}

const NONE = "__none__";

export default function InsuranceEmployeeSelect({
  id,
  companyId,
  value,
  onChange,
  placeholder,
  disabled,
}: Props) {
  const { i18n } = useTranslation();
  const en = i18n.language.startsWith("en");
  const { data: employees = [], isLoading } = useInsuranceEmployees(companyId || undefined);
  return (
    <Select
      value={value || NONE}
      disabled={disabled || !companyId || isLoading}
      onValueChange={(next) => onChange(next === NONE ? null : next)}
    >
      <SelectTrigger id={id}>
        <SelectValue placeholder={placeholder ?? (en ? "Choose insurance contact" : "اختر موظف التأمين")} />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>{en ? "No contact selected" : "بدون موظف محدد"}</SelectItem>
        {employees.map((employee) => (
          <SelectItem key={employee.id} value={employee.id}>
            {employee.name}
            {employee.title ? ` — ${employee.title}` : ""}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

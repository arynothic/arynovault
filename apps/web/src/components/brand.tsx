import { Cloud } from "lucide-react";

export function Brand() {
  return (
    <span className="brand">
      <span className="brand-mark"><Cloud size={21} strokeWidth={2.25} aria-hidden="true" /></span>
      <span>CloudVault</span>
    </span>
  );
}

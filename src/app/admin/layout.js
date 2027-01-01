import AdminMfaGate from "@/components/AdminMfaGate";
import AdminNav from "@/components/admin/AdminNav";

// Admin pages need a two-factor (aal2) session; see AdminMfaGate.
export default function AdminMfaLayout({ children }) {
  return (
    <AdminMfaGate>
      <AdminNav />
      {children}
    </AdminMfaGate>
  );
}

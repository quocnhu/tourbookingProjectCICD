import type { SessionUser } from "@/lib/app-context";

export function employmentLabel(user: SessionUser | null | undefined): string | null {
  if (!user) return null;
  if (user.role === "TOUR_GUIDE" && user.guideProfile?.type) {
    return user.guideProfile.type === "OFFICIAL" ? "Company" : "Freelance";
  }
  if (user.role === "DRIVER" && user.driverProfile?.type) {
    if (user.driverProfile.type === "COMPANY") return "Company";
    if (user.driverProfile.type === "PROVIDER" || user.provider?.isCompany === false) return "Provider";
    return "Freelance";
  }
  if (user.role === "TRANSPORT_PROVIDER" && user.provider) {
    return user.provider.isCompany === false ? "Outsourced provider" : "Company fleet";
  }
  return null;
}

export function roleStatusLabel(user: SessionUser | null | undefined): string | null {
  if (!user) return null;
  const employment = employmentLabel(user);
  return employment ? `${user.role} | ${employment}` : user.role;
}

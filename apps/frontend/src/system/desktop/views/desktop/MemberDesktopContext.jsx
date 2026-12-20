import { createContext, useContext } from "react";

export const MemberDesktopContext = createContext(null);

/** Returns null outside the desktop; archive pages never fabricate a desktop service. */
export function useMemberDesktop() {
  return useContext(MemberDesktopContext);
}

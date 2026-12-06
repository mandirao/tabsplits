import { useQuery } from "@tanstack/react-query";
import type { Person } from "@shared/schema";
import { useAuth } from "@/hooks/useAuth";

/**
 * The signed-in organizer's own diner record, linked to their account (not
 * matched by name), so renaming that diner keeps "you" working.
 */
export function useSelfPerson(): Person | null {
  const { isAuthenticated } = useAuth();
  const { data } = useQuery<Person>({ queryKey: ["/api/me/person"], enabled: isAuthenticated });
  return data ?? null;
}

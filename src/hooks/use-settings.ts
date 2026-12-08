import { useQuery } from "@tanstack/react-query";
import { getSettings } from "@/lib/api";
import { settingsKeys } from "@/lib/settings-keys";

export function useSettings() {
  const query = useQuery({
    queryKey: settingsKeys.all,
    queryFn: getSettings,
    staleTime: 60_000,
    retry: 1,
  });

  const aiProvider = query.data?.data?.ai?.provider ?? null;
  const aiEnabled = query.data?.data?.runtime?.capabilities?.enrichment ?? false;

  return {
    settings: query.data?.data ?? null,
    aiProvider,
    aiEnabled,
    runtime: query.data?.data?.runtime ?? null,
    isLoading: query.isLoading,
    isError: query.isError,
  };
}

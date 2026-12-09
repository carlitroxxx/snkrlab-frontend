import { createContext, useContext } from "react";

export const TelemetriaContext = createContext(null);

export function useTelemetria() {
    return useContext(TelemetriaContext);
}

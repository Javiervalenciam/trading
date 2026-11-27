/**
 * Fábrica de venues.
 *
 * Selecciona la implementación de `Venue` según la configuración.
 * Para añadir un venue real, crea su clase (que implemente `Venue`) y añade
 * un caso aquí. El resto del sistema no necesita cambios.
 */

import type { Config } from "../config/index.js";
import type { Venue } from "./venue.js";
import { VenueSimulado } from "./venueSimulado.js";
import { VenueBinancePaper } from "./binancePaper.js";
import { VenueBinanceTestnet } from "./binanceTestnet.js";

export type { Venue, PeticionOrden } from "./venue.js";

export function crearVenue(config: Config): Venue {
  switch (config.mercado.venue) {
    case "simulado":
      return new VenueSimulado({
        par: config.mercado.par,
        tamTick: 0.000001,
        precioInicial: 0.0226,
        volatilidad: 0.0008,
      });

    // Precios REALES de Binance (datos públicos, sin API key) y dinero FICTICIO.
    case "binance-paper":
      return new VenueBinancePaper({
        par: config.mercado.par,
        comisionBps: config.mercado.comisionMakerBps,
        feed: config.mercado.feed,
      });

    // Órdenes REALES en el Spot Testnet de Binance (saldos ficticios): valida la ejecución.
    case "binance-testnet":
      return new VenueBinanceTestnet({
        par: config.mercado.par,
        apiKey: config.binance.testnetApiKey,
        apiSecret: config.binance.testnetApiSecret,
        comisionBps: config.mercado.comisionMakerBps,
        feed: config.mercado.feed,
      });

    // case "kuru":
    //   return new VenueKuru({ ...config.cadena, par: config.mercado.par });
    // case "hyperliquid":
    //   return new VenueHyperliquid({ ... });

    default:
      throw new Error(
        `Venue no soportado: "${config.mercado.venue}". ` +
          `Implementa la interfaz Venue y regístralo en crearVenue().`,
      );
  }
}

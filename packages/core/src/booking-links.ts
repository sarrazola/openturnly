/**
 * Narrow a public catalog to the person on a printed booking link. The URL can only
 * take things away from this catalog, never expose a service hidden behind another link.
 * An old poster for a person who has left falls back to the normal booking page.
 */
export function professionalCatalog<
  P extends { id: string; serviceIds: string[] },
  L extends { id: string; serviceIds: string[]; professionalIds: string[] },
  S extends { id: string },
>(catalog: { professionals: P[]; locations: L[]; services: S[] }, id: string | null) {
  const person = catalog.professionals.find((member) => member.id === id);
  if (!person) return null;
  const services = catalog.services.filter((service) => person.serviceIds.includes(service.id));
  const locations = catalog.locations.filter(
    (place) =>
      place.professionalIds.includes(person.id) &&
      services.some((service) => place.serviceIds.includes(service.id)),
  );
  return locations.length ? { person, locations, services } : null;
}

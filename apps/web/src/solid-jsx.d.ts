import "solid-js";

/**
 * Attribute typings Solid's JSX omits. Shared here so every component typechecks on its own;
 * the runtime needs nothing from this file.
 */
declare module "solid-js" {
  namespace JSX {
    // Solid assigns `inert` as a property, which jsdom does not reflect to the attribute; the
    // `bool:` form writes the attribute itself, as browsers do for the property.
    interface ExplicitBoolAttributes {
      inert: boolean;
    }
    // Solid's SVG typings omit `focusable`.
    interface SvgSVGAttributes<T> {
      focusable?: "true" | "false" | "auto" | undefined;
    }
  }
}

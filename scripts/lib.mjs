/**
 * The shared library (scorpious187s-lib), a required dependency.
 *
 * Everything this module takes from the library comes through this one file,
 * so the cross-module path lives in a single place. The path is relative on
 * purpose: an absolute '/modules/...' import breaks under a route prefix.
 */
export * from "../../scorpious187s-lib/scripts/api.js";

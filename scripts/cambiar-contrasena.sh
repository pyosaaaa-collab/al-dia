#!/bin/bash
# Cambia la contraseña de Al día. Se escribe dos veces (sin verse) para evitar erratas.
# Va directa a GitHub como secreto: no queda guardada en este ordenador ni en el historial.
set -e
REPO="pyosaaaa-collab/al-dia"

while true; do
  read -r -s -p "Nueva contraseña para Al día: " P1; echo
  read -r -s -p "Repítela: " P2; echo
  # Sin espacios al principio ni al final.
  P1="$(printf '%s' "$P1" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
  P2="$(printf '%s' "$P2" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')"
  if [ -z "$P1" ]; then echo "Está vacía. Prueba otra vez."; continue; fi
  if [ "$P1" != "$P2" ]; then echo "No coinciden. Prueba otra vez."; continue; fi
  if [ "${#P1}" -lt 6 ]; then echo "Mejor que tenga al menos 6 caracteres. Prueba otra vez."; continue; fi
  break
done

printf '%s' "$P1" | gh secret set AL_DIA_PASSWORD --repo "$REPO"
unset P1 P2
echo "Contraseña guardada. Republicando la app con ella..."
gh workflow run actualizar.yml --repo "$REPO" --ref main
echo "Listo. En 1-2 minutos la app ya pedirá la contraseña nueva."

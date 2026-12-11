"""Errores que la línea de órdenes trata aparte. Módulo ligero: cli.py lo importa en cada orden."""


class Refused(Exception):
    """Un cambio de la app que no se puede aplicar: no se guarda nada y tm sale con código 2. El mensaje es una frase
    en castellano que la app enseña tal cual."""


"""地理离线批次使用独立米制投影。绝不把两个投影下的点放进同一棵空间索引。"""
from os import environ

REGION = environ.get("METRO_REGION","northeast")
CHONGQING = REGION == "cqdata"
TRAMS = REGION == "dalian"
EPSG = 32648 if CHONGQING else 32651
PROVINCES = ("chongqing",) if CHONGQING else ("liaoning",) if TRAMS else ("liaoning","shandong")
CITIES = {"chongqing": ("cq",), "liaoning": ("dl",) if TRAMS else ("dl","sy"), "shandong": ("qd",)}
TILESET = "e105_n30_e110_n25" if CHONGQING else "e120_n40_e125_n35"

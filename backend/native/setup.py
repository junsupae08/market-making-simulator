import sys

from pybind11.setup_helpers import Pybind11Extension, build_ext
from setuptools import setup

flags = ["/O2"] if sys.platform == "win32" else ["-O3", "-Wall", "-Wextra", "-Wshadow"]

setup(
    ext_modules=[
        Pybind11Extension(
            "factorlab_native",
            ["src/bindings.cpp"],
            depends=["src/engine.hpp", "src/parallel.hpp", "src/random.hpp"],
            cxx_std=20,
            extra_compile_args=flags,
        )
    ],
    cmdclass={"build_ext": build_ext},
)

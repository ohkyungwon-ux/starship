// geo file created by FreeCAD for meshing with GMSH meshing software

// Open brep geometry
Merge "Fluid_Geometry.brep";

// Characteristic Length
// ShipSurface
Characteristic Length { 35, 35, 35, 34, 34, 34, 28, 28, 28, 30, 30, 30, 43, 43, 43, 37, 37, 37, 33, 33, 33, 32, 32, 32, 29, 29, 29, 31, 31, 31, 44, 44, 44, 38, 38, 38, 41, 41, 41, 39, 39, 39, 42, 42, 42, 40, 40, 40, 26, 26, 26, 21, 21, 21, 18, 18, 18, 17, 17, 17, 12, 12, 12, 13, 13, 13, 27, 27, 27, 20, 20, 20, 36, 25, 25, 25, 22, 22, 22, 24, 24, 24, 23, 23, 23, 15, 15, 15, 16, 16, 16, 11, 11, 11, 14, 14, 14, 19, 19, 9, 9, 10, 10 } = 349.99999999999994;

// min, max Characteristic Length
Mesh.CharacteristicLengthMax = 12000.0;
Mesh.CharacteristicLengthMin = 0.0;

// Other mesh options
Mesh.RecombineAll = 0;

// GMSH tetra optimizer
Mesh.Optimize = 1;
// Netgen optimizer in GMSH
Mesh.OptimizeNetgen = 0;
Mesh.HighOrderOptimize = 0;

// Mesh order
Mesh.ElementOrder = 1;

// 2D mesh algorithm (1=MeshAdapt, 2=Automatic, 5=Delaunay, 6=Frontal, 7=BAMG, 8=DelQuad)
Mesh.Algorithm = 2;
// 3D mesh algorithm (1=Delaunay, 2=New Delaunay, 4=Frontal, 5=Frontal Delaunay, 6=Frontal Hex, 7=MMG3D, 9=R-tree, 10=hxtDelaunay)
Mesh.Algorithm3D = 1;

// Internal mesh
Physical Volume ("Internal") = {1};

// Boundaries
Physical Surface ("patch_1_0") = {6};
Physical Surface ("patch_2_0") = {1};
Physical Surface ("patch_3_0") = {2, 3, 4, 5};
Physical Surface ("patch_4_0") = {7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30};

// Meshing
Mesh 3;

// Save
Mesh.Format = 10; // Auto according to extension
Mesh.MshFileVersion = 2.2;

// Ignore Physical definitions and save all elements
Mesh.SaveAll = 0;

// Save in msh for OpenFOAM as its unv converter is outdated
Save "Fluid_Geometry.msh";

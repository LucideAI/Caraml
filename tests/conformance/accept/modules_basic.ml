module M = struct
  let x = 1
  let f y = x + y
  let name = "M"
end
let () = print_int (M.f 2 + M.x); print_newline ()
module Geometry = struct
  type point = { x : float; y : float }
  let origin = { x = 0.; y = 0. }
  let dist a b = sqrt ((a.x -. b.x) ** 2. +. (a.y -. b.y) ** 2.)
  module Units = struct
    let cm = 100.
  end
end
let p = { Geometry.x = 3.; y = 4. }
let () = print_float (Geometry.dist p Geometry.origin); print_newline ()
let () = print_float Geometry.Units.cm; print_newline ()
open M
let () = print_endline name
let () = print_int (List.(length (map succ [1; 2]))); print_newline ()
let total = let open List in fold_left (+) 0 [1; 2; 3]
let () = print_int total; print_newline ()

type shape = Circle of float | Rectangle of float * float | Point
let area = function
  | Circle r -> 3. *. r *. r
  | Rectangle (w, h) -> w *. h
  | Point -> 0.
let () = List.iter (fun s -> print_float (area s); print_newline ())
  [Circle 2.; Rectangle (4., 5.); Point]
type color = Red | Green | Blue
let to_string = function Red -> "red" | Green -> "green" | Blue -> "blue"
let next = function Red -> Green | Green -> Blue | Blue -> Red
let () = print_endline (to_string (next (next Red)))
let () = print_endline (string_of_bool (Red = Red && Red <> Blue))

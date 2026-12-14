type point = { x : int; y : int }
let p = { x = 1; y = 2 }
let () = print_int (p.x + p.y); print_newline ()
let q = { p with x = 10 }
let () = print_int q.x; print_int q.y; print_int p.x; print_newline ()
let norm1 { x; y } = abs x + abs y
let () = print_int (norm1 { x = -3; y = 4 }); print_newline ()
let get_x = function { x = v; _ } -> v
let () = print_int (get_x q); print_newline ()
let make x y = { x; y }
let r = make 7 8
let () = print_int (r.x * r.y); print_newline ()
type person = { name : string; age : int; pos : point }
let bob = { name = "Bob"; age = 30; pos = p }
let () = print_endline (bob.name ^ " " ^ string_of_int (bob.age + bob.pos.y))
let () = print_endline (string_of_bool (p = { x = 1; y = 2 }))

let f ~x ~y = x - y
let () = print_int (f ~y:1 ~x:3); print_newline ()
let greet ?(greeting = "hello") name = greeting ^ " " ^ name
let () = print_endline (greet "ann"); print_endline (greet ~greeting:"hi" "bob")
